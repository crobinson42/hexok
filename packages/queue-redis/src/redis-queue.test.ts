import { EventEmitter } from 'node:events';
import type { QueueMaxDeliveries, QueueSubscribeOptions } from '@hexok/queue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParkInput } from './park.js';
import { cleanTopicScript, promoteDueScript } from './retention.js';
import {
  ackDeletedScript,
  addDelayedScript,
  deleteIdleStreamScript,
  destroyIdleGroupScript,
  releaseConsumer,
  releaseConsumerScript,
  retryLaterScript,
} from './scripts.js';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

class FakeRedis extends EventEmitter {
  static instances: FakeRedis[] = [];
  static initialStatus = 'ready';
  readonly calls: unknown[][] = [];
  pending: Pending | undefined;
  trimRemoves = 0;
  failXadd = false;
  failCreate: Error | undefined;
  failXautoclaim: Error | undefined;
  autoclaimEntries: unknown[] = [];
  holdCreate = false;
  heldCreate: Pending | undefined;
  /** Commands never settle, as on a socket that stopped answering. */
  stalled = false;
  /** A reconnecting client: commands sit in the offline queue until the test ends the outage. */
  offline = false;
  status = FakeRedis.initialStatus;

  /** What `openRedis` passed to the constructor. */
  readonly args: unknown[];

  constructor(...args: unknown[]) {
    super();
    this.args = args;
    FakeRedis.instances.push(this);
  }

  connect(): Promise<void> {
    this.calls.push(['connect']);
    this.status = 'connecting';
    return Promise.resolve();
  }

  becomeReady(): void {
    this.status = 'ready';
    this.emit('ready');
  }

  goOffline(): void {
    this.status = 'reconnecting';
    this.offline = true;
  }

  #stuck(): boolean {
    return this.stalled || this.offline;
  }

  xadd(...args: unknown[]): Promise<string> {
    this.calls.push(['xadd', ...args]);
    if (this.#stuck()) return new Promise(() => {});
    if (this.failXadd) {
      // ioredis puts the command and its args on a ReplyError.
      const error = Object.assign(new Error('xadd failed'), {
        command: { name: 'xadd', args: args.map(String) },
      });
      error.name = 'ReplyError';
      return Promise.reject(error);
    }
    return Promise.resolve('1-0');
  }

  xtrim(...args: unknown[]): Promise<number> {
    this.calls.push(['xtrim', ...args]);
    return Promise.resolve(this.trimRemoves);
  }

  xgroup(...args: unknown[]): Promise<string> {
    this.calls.push(['xgroup', ...args]);
    if (this.#stuck()) return new Promise(() => {});
    if (args[0] === 'DESTROY') {
      const replyKey = ['GROUPS', args[1]].join('\0');
      const groups = this.xinfoReplies.get(replyKey);
      if (Array.isArray(groups)) {
        this.xinfoReplies.set(
          replyKey,
          groups.filter((row: unknown[]) => row[1] !== args[2]),
        );
      }
    }
    if (args[0] === 'DELCONSUMER') {
      const replyKey = ['CONSUMERS', args[1], args[2]].join('\0');
      const consumers = this.xinfoReplies.get(replyKey);
      if (Array.isArray(consumers)) {
        this.xinfoReplies.set(
          replyKey,
          consumers.filter((row: unknown[]) => row[1] !== args[3]),
        );
      }
    }
    if (args[0] === 'CREATE' && this.failCreate) {
      return Promise.reject(this.failCreate);
    }
    if (args[0] === 'CREATE' && this.holdCreate) {
      return new Promise((resolve, reject) => {
        this.heldCreate = { resolve: () => resolve('OK'), reject };
      });
    }
    return Promise.resolve('OK');
  }

  /** The doorbell's blocking read. It settles when a test rings or fails it. */
  xread(...args: unknown[]): Promise<unknown> {
    this.calls.push(['xread', ...args]);
    if (this.offline) return new Promise(() => {});
    const rung = this.rung;
    if (rung !== undefined) {
      this.rung = undefined;
      return Promise.resolve(rung);
    }
    return new Promise((resolve, reject) => {
      this.pending = {
        resolve: (value) => {
          this.pending = undefined;
          resolve(value);
        },
        reject: (error) => {
          this.pending = undefined;
          reject(error);
        },
      };
    });
  }

  /** Rows a ring left while no doorbell read was waiting. The next read takes them. */
  rung: unknown;

  /** Settles the doorbell read with `rows`, or leaves them for the next read. */
  ring(rows: unknown): void {
    if (this.pending) this.pending.resolve(rows);
    else this.rung = rows;
  }

  /** Every entry added to each stream, by key. Each group reads them in order, as Redis does. */
  readonly streams = new Map<string, unknown[]>();

  /** How many entries of a stream each group has read, by `key\0group`. */
  readonly #readBy = new Map<string, number>();

  /** The entries of `key` that `group` has not read. */
  unreadBy(key: string, group: string): unknown[] {
    const read = this.#readBy.get(`${key}\0${group}`) ?? 0;
    return (this.streams.get(key) ?? []).slice(read);
  }

  /** Errors the next non-blocking reads reject with, in order. */
  readonly failReads: Error[] = [];

  /** A non-blocking group read: up to `COUNT` entries the group has not read, or null. */
  xreadgroup(...args: unknown[]): Promise<unknown> {
    this.calls.push(['xreadgroup', ...args]);
    if (this.#stuck()) return new Promise(() => {});
    const failure = this.failReads.shift();
    if (failure) return Promise.reject(failure);
    const group = String(args[1]);
    const count = Number(args[args.indexOf('COUNT') + 1]);
    const key = String(args[args.indexOf('STREAMS') + 1]);
    const entries = this.unreadBy(key, group).slice(0, count);
    if (entries.length === 0) return Promise.resolve(null);
    const read = this.#readBy.get(`${key}\0${group}`) ?? 0;
    this.#readBy.set(`${key}\0${group}`, read + entries.length);
    return Promise.resolve([[key, entries]]);
  }

  /** The newest id per stream key, for `XREVRANGE + - COUNT 1`. */
  readonly tails = new Map<string, string>();

  xrevrange(...args: unknown[]): Promise<unknown[]> {
    this.calls.push(['xrevrange', ...args]);
    if (this.#stuck()) return new Promise(() => {});
    const tail = this.tails.get(String(args[0]));
    return Promise.resolve(tail === undefined ? [] : [[tail, []]]);
  }

  /** Stream keys with an entry after every group's last-delivered id. `XRANGE` on them finds one. */
  readonly unread = new Set<string>();

  xrange(...args: unknown[]): Promise<unknown[]> {
    this.calls.push(['xrange', ...args]);
    const key = String(args[0]);
    return Promise.resolve(
      this.unread.has(key) ? [['9-0', ['payload', '{}']]] : [],
    );
  }

  /** XPENDING replies by consumer name. A consumer not listed owns nothing. */
  pendingByConsumer = new Map<string, unknown[]>();

  /** XPENDING replies by entry id. An id not listed counts as one delivery. */
  pendingById = new Map<string, unknown[]>();

  holdXpending = false;
  heldXpending: Pending | undefined;

  xpending(...args: unknown[]): Promise<unknown[]> {
    this.calls.push(['xpending', ...args]);
    const reply = this.#pendingReply(args);
    if (this.holdXpending) {
      this.holdXpending = false;
      return new Promise((resolve, reject) => {
        this.heldXpending = { resolve: () => resolve(reply), reject };
      });
    }
    return Promise.resolve(reply);
  }

  #pendingReply(args: unknown[]): unknown[] {
    if (args.length >= 6) {
      return this.pendingByConsumer.get(String(args[5])) ?? [];
    }
    if (args[2] !== undefined && args[2] === args[3] && args[2] !== '-') {
      const id = String(args[2]);
      return this.pendingById.get(id) ?? [[id, 'consumer', 0, 1]];
    }
    return [];
  }

  pipeline(): FakePipeline {
    return new FakePipeline(this);
  }

  /** Runs the consumer release script with this fake's own XPENDING and DELCONSUMER, as Redis would. */
  readonly scripts: unknown[] = [];

  /** Keys, `key\0group`, and `key\0group\0consumer` that another client removed. A script on them replies -1. */
  readonly gone = new Set<string>();

  async eval(script: unknown, ...args: unknown[]): Promise<unknown> {
    this.calls.push(['eval', ...args]);
    this.scripts.push(script);
    if (script === ackDeletedScript) return [];
    if (script === addDelayedScript) {
      if (!this.failAddDelayed) return 1;
      const error = Object.assign(new Error('delayed add failed'), {
        command: { name: 'eval', args: args.map(String) },
      });
      error.name = 'ReplyError';
      throw error;
    }
    if (script === promoteDueScript) {
      // One reply per topic: `numkeys` counts a delayed set and a stream for each, and the settings hash.
      return Array.from({ length: (Number(args[0]) - 1) / 2 }, (_, i) => {
        const reply = this.promoteReplies.get(String(args[2 + i * 2]));
        return reply ?? this.promoteReply;
      });
    }
    if (script === retryLaterScript) return this.retryReply;
    if (script === cleanTopicScript) {
      if (this.failClean) throw new Error('clean failed');
      return this.cleanReply;
    }
    const path = args.slice(1, 4).map(String);
    for (let depth = 1; depth <= 3; depth += 1) {
      if (this.gone.has(path.slice(0, depth).join('\0'))) return -1;
    }
    if (script === destroyIdleGroupScript) {
      const [, key, group] = args;
      if (this.#seen(['CONSUMERS', key, group]).length > 0) return 0;
      if (this.unread.has(String(key))) return 2;
      await this.xgroup('DESTROY', key, group);
      return 1;
    }
    if (script === deleteIdleStreamScript) {
      const [, key, idleMs] = args;
      if (this.#seen(['GROUPS', key]).length > 0) return 0;
      const stream = this.#seen(['STREAM', key]);
      const last = String(stream[stream.indexOf('last-generated-id') + 1]);
      const ms = Number(last.split('-')[0]);
      if (!(ms > 0) || ms > Date.now() - Number(idleMs)) return 0;
      await this.del(key);
      return 1;
    }
    if (script !== releaseConsumerScript) throw new Error('unknown script');
    const [, key, group, consumer] = args;
    const owned = await this.xpending(key, group, '-', '+', 1, consumer);
    if (owned.length > 0) return 0;
    await this.xgroup('DELCONSUMER', key, group, consumer);
    return 1;
  }

  failClean = false;

  /** What the cleanup script replies: nothing removed, nothing waiting. */
  cleanReply: unknown = ['', 0, 0, 0, 0, '', []];

  /** The arguments of each cleanup run, after the key count. */
  get cleans(): unknown[][] {
    const evals = this.calls.filter((call) => call[0] === 'eval');
    return evals
      .filter((_, i) => this.scripts[i] === cleanTopicScript)
      .map((call) => call.slice(2));
  }

  /** What the retry script replies: 1 acked and added the replacement, 0 the entry was no longer pending. */
  retryReply: unknown = 1;

  /** What the promote script replies for each topic: how many entries moved, or -1 at the back-pressure mark. Nothing is due by default. */
  promoteReply = 0;

  /** A promote reply for one topic, by stream key, such as a Redis error string. */
  readonly promoteReplies = new Map<string, number | string>();

  failAddDelayed = false;

  xack(...args: unknown[]): Promise<number> {
    this.calls.push(['xack', ...args]);
    return Promise.resolve(1);
  }

  xclaim(...args: unknown[]): Promise<unknown[]> {
    this.calls.push(['xclaim', ...args]);
    return Promise.resolve([]);
  }

  /** Replies to each `XAUTOCLAIM` as is, such as a Redis 6.2 reply with `nil` for a deleted entry. */
  autoclaimReplies: unknown[][] = [];

  holdAutoclaim = false;

  xautoclaim(...args: unknown[]): Promise<unknown[]> {
    this.calls.push(['xautoclaim', ...args]);
    if (this.holdAutoclaim) return new Promise(() => {});
    if (this.failXautoclaim) return Promise.reject(this.failXautoclaim);
    const reply = this.autoclaimReplies.shift();
    if (reply) return Promise.resolve(reply);
    return Promise.resolve(['0-0', this.autoclaimEntries.splice(0)]);
  }

  scanPages: Array<[string, string[]]> = [['0', []]];
  xinfoReplies = new Map<string, unknown>();
  /** What a script sees when Redis changed after the `XINFO` that `maintain` read. Keyed like `xinfoReplies`. */
  scriptXinfo = new Map<string, unknown>();

  #seen(args: unknown[]): unknown[] {
    const key = args.map(String).join('\0');
    const reply = this.scriptXinfo.get(key) ?? this.xinfoReplies.get(key);
    return Array.isArray(reply) ? reply : [];
  }

  failXinfo = new Map<string, Error>();
  #scanCursor = 0;

  scan(...args: unknown[]): Promise<[string, string[]]> {
    this.calls.push(['scan', ...args]);
    const page = this.scanPages[this.#scanCursor] ?? ['0', []];
    this.#scanCursor += 1;
    return Promise.resolve(page);
  }

  xinfo(...args: unknown[]): Promise<unknown> {
    this.calls.push(['xinfo', ...args]);
    if (this.#stuck()) return new Promise(() => {});
    const key = String(args[1]);
    const failure = this.failXinfo.get(key);
    if (failure) return Promise.reject(failure);
    const replyKey = args.map(String).join('\0');
    return Promise.resolve(this.xinfoReplies.get(replyKey) ?? []);
  }

  del(...args: unknown[]): Promise<number> {
    this.calls.push(['del', ...args]);
    return Promise.resolve(1);
  }

  disconnect(): void {
    this.calls.push(['disconnect']);
    if (this.offline) return;
    this.status = 'end';
    this.pending?.reject(new Error('Connection is closed'));
  }

  quit(): Promise<string> {
    this.calls.push(['quit']);
    if (this.#stuck()) return new Promise(() => {});
    this.status = 'end';
    return Promise.resolve('OK');
  }
}

class FakePipeline {
  readonly #redis: FakeRedis;
  readonly #ops: Array<() => Promise<unknown>> = [];

  constructor(redis: FakeRedis) {
    this.#redis = redis;
  }

  xpending(...args: unknown[]): this {
    this.#ops.push(() => this.#redis.xpending(...args));
    return this;
  }

  async exec(): Promise<Array<[Error | null, unknown]>> {
    const replies: Array<[Error | null, unknown]> = [];
    for (const op of this.#ops) {
      try {
        replies.push([null, await op()]);
      } catch (error) {
        replies.push([
          error instanceof Error ? error : new Error(String(error)),
          null,
        ]);
      }
    }
    return replies;
  }
}

vi.mock('ioredis', () => ({ Redis: FakeRedis, default: FakeRedis }));

const { RedisLifecycle } = await import('@hexok/ioredis-lifecycle');

const { RedisQueue } = await import('./redis-queue.js');
const { LifecycleError } = await import('./index.js');

/** The commands client opened just before `doorbell`, by the same queue's `start()`. */
function commandsOf(doorbell: FakeRedis): FakeRedis {
  const commands =
    FakeRedis.instances[FakeRedis.instances.indexOf(doorbell) - 1];
  if (!commands?.calls.some((call) => call[0] === 'xgroup')) {
    throw new Error('missing commands client');
  }
  return commands;
}

/** Adds entries to the streams, as another process's `XADD` would, without ringing the doorbell. */
function add(doorbell: FakeRedis, rows: Array<[string, unknown[]]>): void {
  const commands = commandsOf(doorbell);
  for (const [key, entries] of rows) {
    commands.streams.set(key, [
      ...(commands.streams.get(key) ?? []),
      ...entries,
    ]);
    const last = entries.at(-1);
    if (Array.isArray(last)) {
      commands.tails.set(key, String(last[0]));
      doorbell.tails.set(key, String(last[0]));
    }
  }
}

/**
 * Delivers `rows` the way Redis would: the entries join their streams for every group to read, and the doorbell rings.
 * `XREAD COUNT 1` replies with the first new entry of each stream.
 */
function deliver(
  doorbell: FakeRedis | undefined,
  rows: Array<[string, unknown[]]>,
): void {
  if (!doorbell) throw new Error('missing doorbell client');
  add(doorbell, rows);
  doorbell.ring(rows.map(([key, entries]) => [key, entries.slice(0, 1)]));
}

function subscribe<T>(
  queue: {
    subscribe: (
      topic: string,
      options: QueueSubscribeOptions<T>,
    ) => Promise<void>;
  },
  topic: string,
  options: Omit<QueueSubscribeOptions<T>, 'maxDeliveries'> & {
    readonly maxDeliveries?: QueueMaxDeliveries;
  },
): Promise<void> {
  const maxDeliveries = options.maxDeliveries ?? 'unlimited';
  return queue.subscribe(topic, {
    consumerGroup: options.consumerGroup,
    handler: options.handler,
    maxDeliveries,
    ...(options.startFrom === undefined
      ? {}
      : { startFrom: options.startFrom }),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
}

describe('RedisQueue commands', () => {
  afterEach(async () => {
    vi.useRealTimers();
    FakeRedis.instances.length = 0;
  });

  it('requires keepUnfinishedFor, and names the replacement of a removed option', () => {
    const redis = 'redis://127.0.0.1:6379';
    const create = (config: object) => () =>
      new RedisQueue({ redis, ...config } as ConstructorParameters<
        typeof RedisQueue
      >[0]);
    expect(create({})).toThrow(
      "queue: keepUnfinishedFor is required. It says how long a message waits for a group to finish it. Pass { days: 7 }, { hours: 2 }, or 'forever'.",
    );
    const keepUnfinishedFor = { days: 7 };
    expect(create({ keepUnfinishedFor, retentionMs: 1000 })).toThrow(
      'queue: retentionMs was removed in 4.0. keepUnfinishedFor says',
    );
    expect(create({ keepUnfinishedFor, trim: false })).toThrow(
      'queue: trim was removed in 4.0. keepUnfinishedFor says',
    );
    expect(create({ keepUnfinishedFor, maxLen: 0 })).toThrow(
      'queue: maxLen must be a positive integer',
    );
    expect(create({ keepUnfinishedFor })).not.toThrow();
  });

  it('XADDs without a cap unless maxLen is set', async () => {
    const adds: unknown[][] = [];
    for (const config of [{}, { maxLen: 500 }]) {
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
        ...config,
      });
      await queue.start();
      await queue.publish('jobs', 'nope');
      adds.push(
        ...(FakeRedis.instances.at(-1)?.calls ?? []).filter(
          (call) => call[0] === 'xadd',
        ),
      );
      await queue.stop();
    }
    expect(adds).toEqual([
      ['xadd', 'hexok:queue:jobs', '*', 'payload', '"nope"'],
      [
        'xadd',
        'hexok:queue:jobs',
        'MAXLEN',
        '~',
        500,
        '*',
        'payload',
        '"nope"',
      ],
    ]);
  });

  it('cleans a topic with its own choice on the first publish, every 1,000 publishes, and every minute', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: { days: 7 },
      maxLen: 500,
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all(
      Array.from({ length: 1000 }, (_, n) => queue.publish('jobs', { n })),
    );
    const clean = (startedMsAgo: number) => [
      'hexok:queue:jobs',
      'hexok:queue-delayed:jobs',
      'hexok:queue:',
      'jobs',
      '604800000:500',
      startedMsAgo,
      86_400_000,
      10_000,
      -1,
    ];
    expect(commands.cleans).toEqual([clean(2000)]);
    await queue.publish('jobs', {});
    expect(commands.cleans).toEqual([clean(2000), clean(2000)]);
    await vi.advanceTimersByTimeAsync(58_000);
    expect(commands.cleans).toHaveLength(3);
    expect(commands.cleans[2]).toEqual(clean(60_000));
    await queue.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(commands.cleans).toHaveLength(3);
  });

  it('a subscriber cleans its topic every minute and passes no choice of its own', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: { hours: 1 },
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await subscribe(queue, 'orders', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commands.cleans).toEqual([
      [
        'hexok:queue:orders',
        'hexok:queue-delayed:orders',
        'hexok:queue:',
        'orders',
        '',
        0,
        86_400_000,
        10_000,
        3_600_000,
      ],
    ]);
    await queue.stop();
  });

  it('runs a cleanup under its own lifecycle operation, and a failure does not fail the publish', async () => {
    const run = vi.spyOn(RedisLifecycle.prototype, 'run');
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.failClean = true;
    await expect(queue.publish('jobs', { n: 1 })).resolves.toBe('1-0');
    expect(run.mock.calls.map((call) => call[0])).toEqual(['publish', 'clean']);
    run.mockRestore();
    expect(logs.calls).toEqual([
      [
        'error',
        new Error('clean failed'),
        { adapter: 'queue', connection: 'commands', topic: 'jobs' },
      ],
    ]);
    await queue.stop();
  });

  it('logs what a cleanup removed or found, and does not repeat a standing warning every run', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: { hours: 1 },
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const fields = { adapter: 'queue', connection: 'commands', topic: 'jobs' };
    commands.cleanReply = ['forever:0', 12, 3, 10_000, 1, 'slow', ['slow']];
    await queue.publish('jobs', {});
    expect(logs.calls).toEqual([
      [
        'warn',
        'queue: another publisher of this topic has a different keepUnfinishedFor or maxLen. The most recently started one is used.',
        { ...fields, previous: 'forever:0', current: '3600000:0' },
      ],
      [
        'warn',
        'queue: removed messages that were not finished within keepUnfinishedFor',
        { ...fields, removed: 12, removedDelayed: 3, groups: ['slow'] },
      ],
      [
        'error',
        new Error(
          'queue: the topic is at maxLen, and each publish deletes messages that are not finished',
        ),
        { ...fields, group: 'slow' },
      ],
      [
        'warn',
        'queue: many messages are waiting for a group to finish them',
        { ...fields, waiting: 10_000, group: 'slow' },
      ],
    ]);
    logs.calls.length = 0;
    commands.cleanReply = ['', 0, 0, 20_000, 0, '', []];
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(logs.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logs.calls).toEqual([
      [
        'warn',
        'queue: messages are waiting on a topic that has no subscriber',
        { ...fields, waiting: 20_000, group: undefined },
      ],
    ]);
    await queue.stop();
  });

  it('parks a failed publish and encode, and not a failed cleanup', async () => {
    const parked: ParkInput[] = [];
    const quarantine = {
      async park(input: ParkInput) {
        parked.push(input);
        return { id: 'q1' };
      },
    };
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.failXadd = true;
    await expect(queue.publish('jobs', { a: 1 })).rejects.toThrow(
      'xadd failed',
    );
    expect(parked[0]).toMatchObject({
      source: 'queue',
      operation: 'publish',
      subject: 'jobs',
      payload: { a: 1 },
      context: { adapter: 'redis' },
    });

    commands.failXadd = false;
    commands.failClean = true;
    await expect(queue.publish('jobs', { ok: true })).resolves.toBe('1-0');
    expect(parked).toHaveLength(1);

    const encodedThrow = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine,
      encode: () => {
        throw new Error('bad encode');
      },
    });
    await encodedThrow.start();
    await expect(encodedThrow.publish('jobs', { b: 2 })).rejects.toThrow(
      'bad encode',
    );
    expect(parked.at(-1)).toMatchObject({
      operation: 'publish',
      payload: { b: 2 },
      error: { message: 'bad encode' },
    });

    const throwing = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine: {
        async park() {
          throw new Error('store down');
        },
      },
    });
    await throwing.start();
    const failing = FakeRedis.instances.at(-1);
    if (!failing) throw new Error('missing commands client');
    failing.failXadd = true;
    await expect(throwing.publish('jobs', { c: 3 })).rejects.toThrow(
      'xadd failed',
    );
    await queue.stop();
    await encodedThrow.stop();
    await throwing.stop();
  });

  it('parks a missing payload and a decode failure, and not a handler drop', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const quarantine = {
      async park(input: ParkInput) {
        parked.push(input);
        return { id: 'q1' };
      },
    };
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 30_000,
      blockMs: 1000,
      quarantine,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'drop',
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:jobs',
        [
          ['4-1', ['other', 'x']],
          ['4-2', ['payload', 'not-json']],
        ],
      ],
    ]);
    await vi.waitFor(() => {
      const acks =
        FakeRedis.instances[0]?.calls.filter((call) => call[0] === 'xack') ??
        [];
      expect(acks).toHaveLength(2);
    });
    expect(parked.map((item) => item.payload)).toEqual([
      { reason: 'missing-payload' },
      { reason: 'decode-failed', raw: 'not-json' },
    ]);
    expect(parked[0]?.subject).toBe('jobs:4-1');
    expect(parked[1]?.operation).toBe('deliver');
    await queue.stop();

    const dropped: ParkInput[] = [];
    const plain = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 30_000,
      blockMs: 1000,
      quarantine: {
        async park(input: ParkInput) {
          dropped.push(input);
          return { id: 'q2' };
        },
      },
    });
    await plain.start();
    await subscribe(plain, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'drop',
    });
    const started = FakeRedis.instances.length;
    deliver(FakeRedis.instances[started - 1], [
      ['hexok:queue:jobs', [['8-1', ['payload', '{"n":1}']]]],
    ]);
    await vi.waitFor(() => {
      expect(
        FakeRedis.instances[started - 2]?.calls.some(
          (call) => call[0] === 'xack',
        ),
      ).toBe(true);
    });
    expect(dropped).toHaveLength(0);
    await plain.stop();
  });

  it('marks a sensitive entry and parks no payload when its publish fails', async () => {
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const secret = { code: 'SECRET-4821' };
    await queue.publish('codes', secret, { sensitive: true });
    expect(commands.calls.find((call) => call[0] === 'xadd')).toEqual([
      'xadd',
      'hexok:queue:codes',
      '*',
      'payload',
      JSON.stringify(secret),
      'sensitive',
      '1',
    ]);

    commands.failXadd = true;
    const thrown = await queue
      .publish('codes', secret, { sensitive: true })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({
      name: 'ReplyError',
      message: 'xadd failed',
    });
    expect(thrown).not.toHaveProperty('command');
    expect(thrown).not.toHaveProperty('cause');
    expect(textOf(thrown)).not.toContain('SECRET-4821');
    expect(parked).toHaveLength(1);
    expect(parked[0]).toMatchObject({
      operation: 'publish',
      subject: 'codes',
      payload: { sensitive: true },
    });
    expect(parked[0]?.error).toEqual({
      name: 'ReplyError',
      message: 'queue: XADD failed',
    });
    expect(textOf(parked)).not.toContain('SECRET-4821');
    expect(textOf(logs.calls)).not.toContain('SECRET-4821');

    const plain = await queue
      .publish('codes', secret)
      .catch((error: unknown) => error);
    expect(plain).toHaveProperty('command.name', 'xadd');
    expect(textOf(plain)).not.toContain('SECRET-4821');
    expect(parked[1]?.error).toEqual({
      name: 'ReplyError',
      message: 'xadd failed',
    });
    await queue.stop();
  });

  it('parks a generic error when a sensitive encode fails', async () => {
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const invalid = Object.assign(
      new Error('invalid payload: code=SECRET-4821'),
      { code: 'E_INVALID' },
    );
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      encode: () => {
        throw invalid;
      },
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const thrown = await queue
      .publish('codes', { code: 'SECRET-4821' }, { sensitive: true })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({
      name: 'Error',
      message: 'queue: encode failed',
      code: 'E_INVALID',
    });
    expect(textOf(thrown)).not.toContain('SECRET-4821');
    expect(parked).toHaveLength(1);
    expect(parked[0]?.payload).toEqual({ sensitive: true });
    expect(parked[0]?.error).toEqual({
      name: 'Error',
      message: 'queue: encode failed',
      code: 'E_INVALID',
    });
    expect(textOf(parked)).not.toContain('SECRET-4821');
    expect(textOf(logs.calls)).not.toContain('SECRET-4821');
    await queue.stop();
  });

  it('logs doorbell connection errors without a topic, since every topic shares it', async () => {
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const doorbell = FakeRedis.instances[1];
    if (!doorbell) throw new Error('missing doorbell client');
    const reset = new Error('read ECONNRESET');
    doorbell.emit('error', reset);
    expect(logs.calls).toEqual([
      ['error', reset, { adapter: 'queue', connection: 'blocking' }],
    ]);
    await queue.stop();
  });

  it('parks and logs nothing from an undecodable sensitive entry', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    await subscribe(queue, 'codes', {
      consumerGroup: 'sms',
      handler: async () => 'ack',
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:codes',
        [['5-1', ['payload', 'code=SECRET-4821', 'sensitive', '1']]],
      ],
    ]);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(1);
    });
    expect(parked[0]).toMatchObject({
      operation: 'deliver',
      subject: 'codes:5-1',
      payload: { reason: 'decode-failed', sensitive: true },
      error: { name: 'Error', message: 'queue: decode failed' },
    });
    expect(parked[0]?.payload).toEqual({
      reason: 'decode-failed',
      sensitive: true,
    });
    expect(logs.calls).toContainEqual([
      'error',
      new Error('queue: decode failed'),
      { adapter: 'queue', topic: 'codes', group: 'sms', id: '5-1' },
    ]);
    expect(textOf(parked)).not.toContain('SECRET-4821');
    expect(textOf(logs.calls)).not.toContain('SECRET-4821');
    await queue.stop();
  });

  it('logs a default decode failure without the entry text', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    await subscribe(queue, 'codes', {
      consumerGroup: 'sms',
      handler: async () => 'ack',
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:codes', [['5-2', ['payload', 'code=SECRET-4821']]]],
    ]);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(1);
    });
    expect(parked[0]).toMatchObject({
      operation: 'deliver',
      subject: 'codes:5-2',
      payload: { reason: 'decode-failed', raw: 'code=SECRET-4821' },
      error: { name: 'Error', message: 'queue: entry is not JSON' },
    });
    expect(logs.calls).toContainEqual([
      'error',
      new Error('queue: entry is not JSON'),
      { adapter: 'queue', topic: 'codes', group: 'sms', id: '5-2' },
    ]);
    expect(textOf(parked[0]?.error)).not.toContain('SECRET-4821');
    expect(textOf(logs.calls)).not.toContain('SECRET-4821');
    await queue.stop();
  });

  describe('a custom decode', () => {
    const failing = (): never => {
      throw new Error('bad decode');
    };

    /** A queue with a custom decode that throws, a sink that records parks, and a handler that counts its calls. */
    async function decoding(
      options: {
        maxDeliveries?: QueueMaxDeliveries;
        onError?: 'ack' | 'retry' | 'drop';
        count?: number;
        decode?: (raw: string) => unknown;
      } = {},
    ) {
      vi.useFakeTimers();
      const parked: ParkInput[] = [];
      const logs = recordingLogger();
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
        logger: logs.sink,
        decode: options.decode ?? failing,
        quarantine: {
          async park(input: ParkInput) {
            parked.push(input);
            return { id: 'q1' };
          },
        },
      });
      const base = FakeRedis.instances.length;
      await queue.start();
      const commands = FakeRedis.instances[base];
      if (!commands) throw new Error('missing commands client');
      if (options.count !== undefined) {
        commands.pendingById.set('6-1', [
          ['6-1', 'consumer', 0, options.count],
        ]);
      }
      const calls: unknown[] = [];
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        maxDeliveries: options.maxDeliveries ?? 3,
        ...(options.onError === undefined ? {} : { onError: options.onError }),
        handler: async (message) => {
          calls.push(message.payload);
          return 'ack';
        },
      });
      return {
        queue,
        commands,
        parked,
        logs,
        calls,
        doorbell: FakeRedis.instances[base + 1],
      };
    }

    const entry = (...extra: string[]): Array<[string, unknown[]]> => [
      [
        'hexok:queue:jobs',
        [['6-1', ['payload', 'code=SECRET-4821', ...extra]]],
      ],
    ];

    it('retries a decode failure like a handler throw, without calling the handler or parking', async () => {
      const { queue, commands, parked, logs, calls, doorbell } =
        await decoding();
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(logs.calls).toHaveLength(1);
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(calls).toEqual([]);
      expect(parked).toEqual([]);
      expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
      expect(logs.calls[0]).toEqual([
        'error',
        new Error('queue: decode failed', { cause: new Error('bad decode') }),
        { adapter: 'queue', topic: 'jobs', group: 'billing', id: '6-1' },
      ]);
      await queue.stop();
    });

    it('logs a thrown value that is not an Error as the cause', async () => {
      const issues = [{ message: 'Expected a string', path: ['code'] }];
      const { queue, logs, doorbell } = await decoding({
        decode: () => {
          throw issues;
        },
      });
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(logs.calls).toHaveLength(1);
      });

      const logged = logs.calls[0]?.[1] as Error;
      expect(logged.message).toBe('queue: decode failed');
      expect(logged.cause).toBe(issues);
      await queue.stop();
    });

    it('leaves the cause out of a sensitive entry, which can quote the payload', async () => {
      const { queue, logs, doorbell } = await decoding({
        decode: () => {
          throw new Error('bad decode: code=SECRET-4821');
        },
      });
      deliver(doorbell, entry('sensitive', '1'));
      await vi.waitFor(() => {
        expect(logs.calls).toHaveLength(1);
      });

      const logged = logs.calls[0]?.[1] as Error;
      expect(logged.message).toBe('queue: decode failed');
      expect(logged.cause).toBeUndefined();
      expect(textOf(logs.calls)).not.toContain('SECRET-4821');
      await queue.stop();
    });

    it('parks decode-failed at the ceiling with the raw text, the attempts, and the exhausted error, then acks', async () => {
      const { queue, commands, parked, logs, calls, doorbell } = await decoding(
        {
          maxDeliveries: 3,
          count: 3,
        },
      );
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(parked).toHaveLength(1);
      });

      expect(calls).toEqual([]);
      expect(parked[0]).toMatchObject({
        operation: 'deliver',
        subject: 'jobs:6-1',
        attempts: 3,
        payload: { reason: 'decode-failed', raw: 'code=SECRET-4821' },
        error: { name: 'Error', message: 'queue: deliveries exhausted' },
      });
      expect(logs.calls).toContainEqual([
        'error',
        new Error('queue: deliveries exhausted'),
        {
          adapter: 'queue',
          topic: 'jobs',
          group: 'billing',
          id: '6-1',
          deliveries: 3,
        },
      ]);
      await vi.waitFor(() => {
        expect(commands.calls.filter((call) => call[0] === 'xack')).toEqual([
          ['xack', 'hexok:queue:jobs', 'billing', '6-1'],
        ]);
      });
      await queue.stop();
    });

    it('parks decode-failed for an entry already past the ceiling', async () => {
      const { queue, parked, calls, doorbell } = await decoding({
        maxDeliveries: 2,
        count: 5,
      });
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(parked).toHaveLength(1);
      });

      expect(calls).toEqual([]);
      expect(parked[0]).toMatchObject({
        attempts: 5,
        payload: { reason: 'decode-failed', raw: 'code=SECRET-4821' },
      });
      await queue.stop();
    });

    it('gives up a decodable entry past the ceiling as a normal give-up', async () => {
      const { queue, parked, calls, doorbell } = await decoding({
        maxDeliveries: 1,
        count: 2,
        decode: (raw) => ({ raw }),
      });
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(parked).toHaveLength(1);
      });

      expect(calls).toEqual([]);
      expect(parked[0]?.payload).toEqual({
        reason: 'deliveries-exhausted',
        payload: { raw: 'code=SECRET-4821' },
      });
      await queue.stop();
    });

    it('acks a decode failure without parking when onError is drop or ack', async () => {
      for (const onError of ['drop', 'ack'] as const) {
        const { queue, commands, parked, calls, doorbell } = await decoding({
          onError,
          count: 1,
        });
        deliver(doorbell, entry());
        await vi.waitFor(() => {
          expect(commands.calls.some((call) => call[0] === 'xack')).toBe(true);
        });
        expect(parked).toEqual([]);
        expect(calls).toEqual([]);
        await queue.stop();
      }
    });

    it('never parks a decode failure when maxDeliveries is unlimited', async () => {
      const { queue, commands, parked, logs, doorbell } = await decoding({
        maxDeliveries: 'unlimited',
        count: 500,
      });
      deliver(doorbell, entry());
      await vi.waitFor(() => {
        expect(logs.calls).toHaveLength(1);
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(parked).toEqual([]);
      expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
      await queue.stop();
    });

    it('keeps the raw text of a sensitive entry out of the log and the park', async () => {
      const { queue, parked, logs, doorbell } = await decoding({
        maxDeliveries: 2,
        count: 2,
      });
      deliver(doorbell, entry('sensitive', '1'));
      await vi.waitFor(() => {
        expect(parked).toHaveLength(1);
      });

      expect(parked[0]).toMatchObject({
        attempts: 2,
        payload: { reason: 'decode-failed', sensitive: true },
        error: { name: 'Error', message: 'queue: deliveries exhausted' },
      });
      expect(parked[0]?.payload).toEqual({
        reason: 'decode-failed',
        sensitive: true,
      });
      expect(textOf(parked)).not.toContain('SECRET-4821');
      expect(textOf(logs.calls)).not.toContain('SECRET-4821');
      expect(textOf(logs.calls)).not.toContain('bad decode');
      await queue.stop();
    });
  });

  describe('retries', () => {
    async function receiving(fields: string[]) {
      vi.useFakeTimers();
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
      });
      const base = FakeRedis.instances.length;
      await queue.start();
      const commands = FakeRedis.instances[base];
      if (!commands) throw new Error('missing commands client');
      const seen: Array<number | undefined> = [];
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        handler: async (message) => {
          seen.push(message.retries);
          return { retryInMs: 10 };
        },
      });
      deliver(FakeRedis.instances[base + 1], [
        ['hexok:queue:jobs', [['7-1', ['payload', '{"n":1}', ...fields]]]],
      ]);
      await vi.waitFor(() => {
        expect(commands.calls.some((call) => call[0] === 'eval')).toBe(true);
      });
      const retry = commands.calls.find((call) => call[0] === 'eval');
      await queue.stop();
      return { seen, member: String(retry?.[7]) };
    }

    it('reads the retries field, counts one more on a replacement, and reads anything else as 0', async () => {
      const three = await receiving(['retries', '3']);
      expect(three.seen).toEqual([3]);
      expect(three.member).toMatch(/^[0-9a-f-]{36}\.4:0:7:billing:/);

      const none = await receiving([]);
      expect(none.seen).toEqual([0]);
      expect(none.member).toMatch(/^[0-9a-f-]{36}\.1:0:7:billing:/);
    });

    it.each(['x', '-1', '1.5', '', '1e3', '99999999999999999999'])(
      'reads %j in the retries field as 0',
      async (value) => {
        const read = await receiving(['retries', value]);
        expect(read.seen).toEqual([0]);
        expect(read.member).toMatch(/^[0-9a-f-]{36}\.1:0:7:billing:/);
      },
    );
  });

  it('does not XCLAIM an empty snapshot and places JUSTID after ids', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 30,
      blockMs: 1000,
    });
    await queue.start();
    let release: (value: 'ack' | 'retry') => void = () => {};
    const gate = new Promise<'ack' | 'retry'>((resolve) => {
      release = resolve;
    });
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => gate,
    });
    await subscribe(queue, 'other', {
      consumerGroup: 'other',
      handler: async () => 'ack',
    });
    await vi.advanceTimersByTimeAsync(10);
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    expect(commands.calls.some((call) => call[0] === 'xclaim')).toBe(false);

    const blocking = FakeRedis.instances[1];
    if (!blocking) throw new Error('missing blocking client');
    deliver(blocking, [
      ['hexok:queue:jobs', [['9-1', ['payload', '{"n":1}']]]],
    ]);
    await vi.waitFor(() => {
      expect(commands.calls.some((call) => call[0] === 'xclaim')).toBe(true);
    });
    const claim = commands.calls.find((call) => call[0] === 'xclaim');
    expect(claim?.[1]).toBe('hexok:queue:jobs');
    expect(claim?.[2]).toBe('billing');
    const just = claim?.lastIndexOf('JUSTID');
    const idAt = claim?.indexOf('9-1');
    expect(idAt).toBeGreaterThan(0);
    expect(just).toBe((claim?.length ?? 0) - 1);
    expect(idAt).toBeLessThan(just ?? 0);
    expect(
      commands.calls
        .filter((call) => call[0] === 'xclaim')
        .every((call) => {
          return call[1] === 'hexok:queue:jobs';
        }),
    ).toBe(true);
    expect(blocking.calls.some((call) => call[0] === 'xclaim')).toBe(false);

    release('retry');
    await vi.waitFor(() => {
      expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    });
    await queue.stop();
  });

  it('does not XACK once unsubscribe or stop stops waiting', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 30_000,
      blockMs: 1000,
      stopTimeoutMs: 100,
    });
    await queue.start();
    let release: (value: 'ack') => void = () => {};
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const blocking = FakeRedis.instances[1];
    deliver(blocking, [['hexok:queue:jobs', [['4-1', ['payload', '{}']]]]]);
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribing = queue.unsubscribe('jobs', {
      consumerGroup: 'billing',
    });
    await vi.advanceTimersByTimeAsync(100);
    await unsubscribing;
    release('ack');
    await vi.waitFor(() => {
      const commands = FakeRedis.instances[0];
      expect(commands?.calls.some((call) => call[0] === 'xack')).toBe(false);
      expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    });

    const queue2 = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 50,
      stopTimeoutMs: 100,
    });
    await queue2.start();
    let release2: (value: 'ack') => void = () => {};
    await subscribe(queue2, 'jobs', {
      consumerGroup: 'billing',
      handler: () =>
        new Promise((resolve) => {
          release2 = resolve;
        }),
    });
    const started = FakeRedis.instances.length;
    const blocking2 = FakeRedis.instances[started - 1];
    deliver(blocking2, [['hexok:queue:jobs', [['4-2', ['payload', '{}']]]]]);
    await vi.advanceTimersByTimeAsync(0);
    const stopping = queue2.stop();
    await vi.advanceTimersByTimeAsync(100);
    await stopping;
    release2('ack');
    await vi.advanceTimersByTimeAsync(0);
    const commands2 = FakeRedis.instances[started - 2];
    expect(commands2?.calls.some((call) => call[0] === 'xack')).toBe(false);
    expect(callsOf(commands2, 'DELCONSUMER')).toHaveLength(0);
    await queue.stop();
  });

  it('removes the local consumer on unsubscribe and stop when nothing is in flight', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 30_000,
      blockMs: 1000,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
    const dropped = callsOf(commands, 'DELCONSUMER');
    expect(dropped).toHaveLength(1);
    expect(dropped[0]?.[2]).toBe('hexok:queue:jobs');
    expect(dropped[0]?.[3]).toBe('billing');
    expect(String(dropped[0]?.[4])).toMatch(/^hexok:/);

    await subscribe(queue, 'other', {
      consumerGroup: 'mail',
      handler: async () => 'ack',
    });
    await queue.stop();
    const stopped = callsOf(commands, 'DELCONSUMER');
    expect(stopped).toHaveLength(2);
    expect(stopped[1]?.[2]).toBe('hexok:queue:other');
    expect(stopped[1]?.[3]).toBe('mail');
    expect(String(stopped[1]?.[4])).toMatch(/^hexok:/);
  });

  it('keeps a consumer that still owns pending entries on unsubscribe and stop', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    for (const topic of ['jobs', 'other']) {
      await subscribe(queue, topic, {
        consumerGroup: 'billing',
        handler: async () => 'retry',
      });
    }
    const consumers = [
      ...new Set(
        commands.calls
          .filter((call) => call[0] === 'xreadgroup')
          .map((call) => String(call[3])),
      ),
    ];
    expect(consumers).toHaveLength(2);
    for (const consumer of consumers) {
      commands.pendingByConsumer.set(consumer, [['7-1', consumer, 1000, 1]]);
    }
    await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
    await queue.stop();
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    const checks = commands.calls.filter((call) => call[0] === 'xpending');
    expect(checks).toEqual(
      consumers.map((consumer, index) => [
        'xpending',
        `hexok:queue:${index === 0 ? 'jobs' : 'other'}`,
        'billing',
        '-',
        '+',
        1,
        consumer,
      ]),
    );
  });

  it('maintain defaults to a dry run and does not write', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.scanPages = [['0', ['hexok:queue:jobs']]];
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 3,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, 'hexok:queue:jobs', {
      name: 'billing',
      consumers: 1,
      pending: 0,
      lastDeliveredId: old,
    });
    scriptConsumer(commands, 'hexok:queue:jobs', 'billing', {
      name: 'hexok:1:abc',
      pending: 0,
      idle: 50_000,
    });

    const report = await queue.maintain({
      retentionMs: 1000,
      idleConsumerMs: 1000,
      dropIdleGroups: { idleMs: 1000 },
      dropIdleStreams: { idleMs: 1000 },
    });

    expect(report).toEqual({
      dryRun: true,
      scanned: 1,
      trimmed: ['jobs'],
      consumersRemoved: [
        {
          topic: 'jobs',
          group: 'billing',
          consumer: 'hexok:1:abc',
          idleMs: 50_000,
        },
      ],
      groupsDestroyed: [{ topic: 'jobs', group: 'billing' }],
      streamsDeleted: [{ topic: 'jobs', length: 3 }],
      stuck: [],
      skipped: [],
    });
    expect(commands.calls.some((call) => call[0] === 'xtrim')).toBe(false);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    expect(callsOf(commands, 'DESTROY')).toHaveLength(0);
    expect(commands.calls.some((call) => call[0] === 'del')).toBe(false);
    const scan = commands.calls.find((call) => call[0] === 'scan');
    expect(scan).toEqual(['scan', '0', 'MATCH', 'hexok:queue:*', 'COUNT', 100]);
    await queue.stop();
  });

  it('maintain does not trim without retentionMs, whatever keepUnfinishedFor says', async () => {
    const old = `${Date.now() - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: { hours: 0.001 },
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 3,
      lastGeneratedId: old,
      groups: 0,
      firstId: old,
    });

    const report = await queue.maintain({ dryRun: false, topics: ['jobs'] });

    expect(report.trimmed).toEqual([]);
    expect(commands.calls.some((call) => call[0] === 'xtrim')).toBe(false);
    await queue.stop();
  });

  it('maintain trims to the retentionMs of the call', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 3,
      lastGeneratedId: old,
      groups: 0,
      firstId: old,
    });

    commands.trimRemoves = 2;

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      retentionMs: 1000,
    });

    expect(report.trimmed).toEqual(['jobs']);
    const xtrim = commands.calls.find((call) => call[0] === 'xtrim');
    expect(xtrim?.slice(1, 4)).toEqual(['hexok:queue:jobs', 'MINID', '~']);
    expect(Number(String(xtrim?.[4]).split('-')[0])).toBeGreaterThanOrEqual(
      now - 1000,
    );
    await queue.stop();
  });

  it('maintain does not report a trim that removed nothing', async () => {
    const old = `${Date.now() - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 3,
      lastGeneratedId: old,
      groups: 0,
      firstId: old,
    });

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      retentionMs: 1000,
    });

    expect(commands.calls.some((call) => call[0] === 'xtrim')).toBe(true);
    expect(report.trimmed).toEqual([]);
    await queue.stop();
  });

  it('maintain writes only the idle hexok consumer, then the opted-in group and stream', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 3,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, 'hexok:queue:jobs', {
      name: 'billing',
      consumers: 1,
      pending: 0,
      lastDeliveredId: old,
    });
    scriptConsumer(commands, 'hexok:queue:jobs', 'billing', {
      name: 'hexok:1:abc',
      pending: 0,
      idle: 50_000,
    });
    const options = {
      dryRun: false,
      topics: ['jobs'],
      retentionMs: 1000,
      idleConsumerMs: 1000,
      dropIdleGroups: { idleMs: 1000 },
      dropIdleStreams: { idleMs: 1000 },
    };

    const report = await queue.maintain(options);

    expect(report.dryRun).toBe(false);
    expect(report.consumersRemoved).toEqual([
      {
        topic: 'jobs',
        group: 'billing',
        consumer: 'hexok:1:abc',
        idleMs: 50_000,
      },
    ]);
    expect(callsOf(commands, 'DELCONSUMER')).toEqual([
      ['xgroup', 'DELCONSUMER', 'hexok:queue:jobs', 'billing', 'hexok:1:abc'],
    ]);
    expect(callsOf(commands, 'DESTROY')).toEqual([
      ['xgroup', 'DESTROY', 'hexok:queue:jobs', 'billing'],
    ]);
    expect(commands.calls.some((call) => call[0] === 'del')).toBe(true);
    expect(commands.calls.some((call) => call[0] === 'scan')).toBe(false);
    const xtrim = commands.calls.find((call) => call[0] === 'xtrim');
    expect(xtrim?.[1]).toBe('hexok:queue:jobs');
    expect(xtrim?.[2]).toBe('MINID');
    await queue.stop();
  });

  it('leaves a pending idle consumer and reports stuck groups', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 1,
      lastGeneratedId: '1-0',
      groups: 1,
      firstId: '1-0',
    });
    scriptGroup(commands, 'hexok:queue:jobs', {
      name: 'billing',
      consumers: 1,
      pending: 4,
      lastDeliveredId: '1-0',
    });
    scriptConsumer(commands, 'hexok:queue:jobs', 'billing', {
      name: 'hexok:1:abc',
      pending: 4,
      idle: 50_000,
    });
    scriptStream(commands, 'hexok:queue:other', {
      length: 2,
      lastGeneratedId: '1-0',
      groups: 1,
      firstId: '1-0',
    });
    scriptGroup(commands, 'hexok:queue:other', {
      name: 'mail',
      consumers: 0,
      pending: 2,
      lastDeliveredId: '1-0',
    });

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs', 'other'],
      idleConsumerMs: 1000,
    });

    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    expect(report.consumersRemoved).toEqual([]);
    expect(report.stuck).toEqual([
      {
        topic: 'jobs',
        group: 'billing',
        pending: 4,
        reason: 'pending-owned-by-idle-consumer',
      },
      {
        topic: 'other',
        group: 'mail',
        pending: 2,
        reason: 'no-consumers',
      },
    ]);
    await queue.stop();
  });

  it('does not remove a consumer this package did not create', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 0,
      lastGeneratedId: '1-0',
      groups: 1,
    });
    scriptGroup(commands, 'hexok:queue:jobs', {
      name: 'billing',
      consumers: 1,
      pending: 0,
      lastDeliveredId: '1-0',
    });
    scriptConsumer(commands, 'hexok:queue:jobs', 'billing', {
      name: 'other:1',
      pending: 0,
      idle: 50_000,
    });

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      idleConsumerMs: 1000,
    });

    expect(report.consumersRemoved).toEqual([]);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    await queue.stop();
  });

  it('destroys an idle group only when asked, and never a 0-0 group', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    for (const [topic, lastDeliveredId] of [
      ['old', old],
      ['fresh', '0-0'],
    ] as const) {
      const key = `hexok:queue:${topic}`;
      scriptStream(commands, key, {
        length: 1,
        lastGeneratedId: old,
        groups: 1,
        firstId: old,
      });
      scriptGroup(commands, key, {
        name: 'billing',
        consumers: 0,
        pending: 0,
        lastDeliveredId,
      });
    }

    const kept = await queue.maintain({
      dryRun: false,
      topics: ['old', 'fresh'],
    });
    expect(kept.groupsDestroyed).toEqual([]);
    expect(callsOf(commands, 'DESTROY')).toHaveLength(0);

    const dropped = await queue.maintain({
      dryRun: false,
      topics: ['old', 'fresh'],
      dropIdleGroups: { idleMs: 1000 },
    });
    expect(dropped.groupsDestroyed).toEqual([
      { topic: 'old', group: 'billing' },
    ]);
    expect(dropped.skipped).toEqual([
      {
        key: 'hexok:queue:fresh',
        reason: 'never-delivered',
        group: 'billing',
      },
    ]);
    expect(callsOf(commands, 'DESTROY')).toEqual([
      ['xgroup', 'DESTROY', 'hexok:queue:old', 'billing'],
    ]);
    await queue.stop();
  });

  it('deletes an idle groupless stream only when asked, and never a 0-0 stream', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:kept', {
      length: 1,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, 'hexok:queue:kept', {
      name: 'billing',
      consumers: 0,
      pending: 0,
      lastDeliveredId: old,
    });
    scriptStream(commands, 'hexok:queue:empty', {
      length: 0,
      lastGeneratedId: old,
      groups: 0,
    });
    scriptStream(commands, 'hexok:queue:fresh', {
      length: 0,
      lastGeneratedId: '0-0',
      groups: 0,
    });

    const kept = await queue.maintain({
      dryRun: false,
      topics: ['kept', 'empty', 'fresh'],
    });
    expect(kept.streamsDeleted).toEqual([]);
    expect(commands.calls.some((call) => call[0] === 'del')).toBe(false);

    const dropped = await queue.maintain({
      dryRun: false,
      topics: ['kept', 'empty', 'fresh'],
      dropIdleStreams: { idleMs: 1000 },
    });
    expect(dropped.streamsDeleted).toEqual([{ topic: 'empty', length: 0 }]);
    expect(dropped.skipped).toContainEqual({
      key: 'hexok:queue:fresh',
      reason: 'never-written',
    });
    expect(commands.calls.filter((call) => call[0] === 'del')).toEqual([
      ['del', 'hexok:queue:empty'],
    ]);
    // The script reads the clock from Redis, so it gets idleMs, not a time from this process.
    expect(
      commands.calls.filter(
        (call) => call[0] === 'eval' && call[2] === 'hexok:queue:empty',
      ),
    ).toEqual([['eval', 1, 'hexok:queue:empty', 1000]]);
    await queue.stop();
  });

  it('continues the scan when one key cannot be inspected', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.scanPages = [
      ['17', ['hexok:queue:bad']],
      ['0', ['hexok:queue:good']],
    ];
    commands.failXinfo.set('hexok:queue:bad', new Error('xinfo failed'));
    scriptStream(commands, 'hexok:queue:good', {
      length: 0,
      lastGeneratedId: '0-0',
      groups: 0,
    });

    const report = await queue.maintain();

    expect(report.scanned).toBe(2);
    expect(report.skipped).toEqual([
      { key: 'hexok:queue:bad', reason: 'xinfo-failed' },
    ]);
    expect(
      commands.calls
        .filter((call) => call[0] === 'xinfo')
        .map((call) => call[1]),
    ).toEqual(['STREAM', 'STREAM', 'GROUPS']);
    await queue.stop();
  });

  it('maintain before start throws', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await expect(queue.maintain()).rejects.toMatchObject({
      code: 'NotStarted',
    });
  });
});

describe('RedisQueue lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeRedis.instances.length = 0;
    FakeRedis.initialStatus = 'ready';
  });

  it('start waits for the commands client to be ready', async () => {
    FakeRedis.initialStatus = 'connecting';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    const starting = queue.start();
    const settled = settledFlag(starting);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled()).toBe(false);
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    expect(commands.calls).toEqual([]);
    commands.becomeReady();
    await starting;
    await expect(queue.publish('jobs', { n: 1 })).resolves.toBe('1-0');
    await queue.stop();
  });

  it('start connects a lazy client', async () => {
    FakeRedis.initialStatus = 'wait';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: { host: '127.0.0.1', lazyConnect: true },
    });
    const starting = queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    expect(commands.calls).toEqual([['connect']]);
    commands.becomeReady();
    await starting;
    await queue.stop();
  });

  it('start logs an error before ready and keeps waiting', async () => {
    FakeRedis.initialStatus = 'connecting';
    const logged: unknown[] = [];
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: { ...silentLogger, error: (message) => logged.push(message) },
    });
    const starting = queue.start();
    const settled = settledFlag(starting);
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:6379');
    commands.emit('error', refused);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled()).toBe(false);
    expect(logged).toEqual([refused]);
    commands.becomeReady();
    await starting;
    const later = new Error('read ECONNRESET');
    commands.emit('error', later);
    expect(logged).toEqual([refused, later]);
    await queue.stop();
  });

  it('stop rejects a pending start and closes its client', async () => {
    FakeRedis.initialStatus = 'connecting';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    const starting = queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await queue.stop();
    await expect(starting).rejects.toMatchObject({ code: 'Stopped' });
    expect(commands.calls).toContainEqual(['disconnect']);
    expect(commands.listenerCount('ready')).toBe(0);
  });

  it('start rejects on end and can start again', async () => {
    FakeRedis.initialStatus = 'connecting';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    const starting = queue.start();
    const first = FakeRedis.instances[0];
    if (!first) throw new Error('missing commands client');
    first.emit('end');
    await expect(starting).rejects.toMatchObject({ code: 'EndedBeforeReady' });
    expect(first.listenerCount('end')).toBe(0);
    await expect(queue.publish('jobs', 1)).rejects.toMatchObject({
      code: 'NotStarted',
    });

    FakeRedis.initialStatus = 'ready';
    await queue.start();
    expect(FakeRedis.instances).toHaveLength(2);
    expect(FakeRedis.instances[1]?.listenerCount('error')).toBe(1);
    await expect(queue.publish('jobs', 1)).resolves.toBe('1-0');
    await queue.stop();
  });

  it('stop disconnects an unready commands client without DELCONSUMER', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.goOffline();
    await expect(promptly(queue.stop())).resolves.toBe('settled');
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    expect(commands.calls).toContainEqual(['disconnect']);
    expect(commands.calls).not.toContainEqual(['quit']);
  });

  it('stop does not wait on a doorbell read that never settles', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const doorbell = FakeRedis.instances[1];
    if (!doorbell) throw new Error('missing doorbell client');
    expect(doorbell.calls.at(-1)?.[0]).toBe('xread');
    doorbell.goOffline();
    await expect(promptly(queue.stop())).resolves.toBe('settled');
    expect(doorbell.calls).toContainEqual(['disconnect']);
    expect(doorbell.calls).not.toContainEqual(['quit']);
  });

  it('stop closes the commands client when its commands never settle', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
      stopTimeoutMs: 1000,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.stalled = true;
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped()).toBe(true);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(1);
    expect(commands.calls).toContainEqual(['disconnect']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('subscribe rejects when stop runs while it creates the group', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.holdCreate = true;
    const subscribing = subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    subscribing.catch(() => undefined);
    const stopping = queue.stop();
    commands.heldCreate?.resolve(undefined);
    await stopping;
    await expect(subscribing).rejects.toMatchObject({ code: 'Stopped' });
    expect(FakeRedis.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a read logs a failed group create and backs off', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    const doorbell = FakeRedis.instances[1];
    if (!commands || !doorbell) throw new Error('missing clients');
    const reads = () =>
      commands.calls.filter((call) => call[0] === 'xreadgroup');
    // subscribe() reads once.
    expect(reads()).toHaveLength(1);
    const wrongType = new Error('WRONGTYPE Operation against a key');
    commands.failCreate = wrongType;
    commands.failReads.push(new Error('NOGROUP No such key'));
    deliver(doorbell, [['hexok:queue:jobs', [['1-1', ['payload', '{}']]]]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.calls).toEqual([
      [
        'error',
        wrongType,
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
        },
      ],
    ]);
    expect(reads()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    // The retry takes the entry. Its read was full, so one more read finds the stream drained.
    expect(reads()).toHaveLength(4);
    expect(commands.calls.filter((call) => call[0] === 'xack')).toHaveLength(1);
    await queue.stop();
  });

  it('recover logs a failed group create', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const wrongType = new Error('WRONGTYPE Operation against a key');
    commands.failXautoclaim = new Error('NOGROUP No such key');
    commands.failCreate = wrongType;
    await vi.advanceTimersByTimeAsync(500);
    expect(logs.calls).toEqual([
      [
        'error',
        wrongType,
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
        },
      ],
    ]);
    await queue.stop();
  });

  it('stop waits for a handler that XAUTOCLAIM dispatched', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.autoclaimEntries = [['3-1', ['payload', '{}']]];
    let release: (value: 'ack') => void = () => {};
    let started = false;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () => {
        started = true;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(started).toBe(true);
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(100);
    expect(stopped()).toBe(false);
    release('ack');
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unsubscribe leaves a newer subscription for the same group alone', async () => {
    // stop() waits for the held release until stopTimeoutMs.
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 100,
    });
    const options = {
      consumerGroup: 'billing',
      handler: async () => 'ack' as const,
    };
    await queue.start();
    await subscribe(queue, 'jobs', options);
    const first = FakeRedis.instances[0];
    if (!first) throw new Error('missing commands client');
    first.holdXpending = true;
    const unsubscribing = queue.unsubscribe('jobs', {
      consumerGroup: 'billing',
    });
    await new Promise((resolve) => setImmediate(resolve));
    await queue.stop();
    await queue.start();
    await subscribe(queue, 'jobs', options);
    first.heldXpending?.resolve(undefined);
    await unsubscribing;
    await expect(subscribe(queue, 'jobs', options)).rejects.toThrow(
      'queue: already subscribed to jobs group billing',
    );
    await queue.stop();
  });

  it('stop leaves no timer behind without subscriptions', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    await queue.publish('jobs', { n: 1 });
    await queue.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop leaves no timer behind with a subscription', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    await queue.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop cancels a doorbell backoff and a read backoff', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    const doorbell = FakeRedis.instances[1];
    if (!commands || !doorbell) throw new Error('missing clients');
    commands.failReads.push(new Error('LOADING'));
    deliver(doorbell, [['hexok:queue:jobs', [['1-1', ['payload', '{}']]]]]);
    await vi.advanceTimersByTimeAsync(0);
    doorbell.pending?.reject(new Error('LOADING'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.calls.map((call) => [call[0], call[2]])).toEqual([
      [
        'error',
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
        },
      ],
      ['error', { adapter: 'queue', connection: 'blocking' }],
    ]);
    const stopping = queue.stop().then(() => 'stopped');
    const waited = vi.advanceTimersByTimeAsync(500).then(() => 'waiting');
    await expect(Promise.race([stopping, waited])).resolves.toBe('stopped');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('RedisQueue reliability', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeRedis.instances.length = 0;
    FakeRedis.initialStatus = 'ready';
  });

  it('recovery skips an entry Redis 6.2 returns as nil, acks the deleted ids, and keeps running', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.autoclaimReplies = [
      ['0-0', [null, ['3-1', ['payload', '{"n":1}']]]],
      ['0-0', [null, ['3-2', ['payload', '{"n":2}']]]],
    ];
    const handled: string[] = [];
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async (message) => {
        handled.push(message.id);
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(500);
    expect(handled).toEqual(['3-1', '3-2']);
    expect(
      commands.scripts.filter((script) => script === ackDeletedScript),
    ).toHaveLength(2);
    expect(logs.calls).toEqual([]);
    await queue.stop();
  });

  it('the heartbeat claims every entry of a read batch while they are handled', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 300,
    });
    await queue.start();
    const releases: Array<(value: 'ack') => void> = [];
    // A read asks for at most the free slots, so three slots let one read return all three.
    await queue.subscribe('jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 'unlimited',
      concurrency: 3,
      handler: () =>
        new Promise<'ack'>((resolve) => {
          releases.push(resolve);
        }),
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:jobs',
        [
          ['4-1', ['payload', '{}']],
          ['4-2', ['payload', '{}']],
          ['4-3', ['payload', '{}']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(100);
    const commands = FakeRedis.instances[0];
    const claims = commands?.calls.filter((call) => call[0] === 'xclaim');
    expect(claims?.[0]?.slice(5)).toEqual(['4-1', '4-2', '4-3', 'JUSTID']);
    for (const release of releases) release('ack');
    await queue.stop();
  });

  it('stop acks a handler that finishes while it waits, then removes the consumer', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    let release: (value: 'ack') => void = () => {};
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(50);
    expect(stopped()).toBe(false);
    release('ack');
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped()).toBe(true);
    const commands = FakeRedis.instances[0];
    expect(commands?.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '4-1'],
    ]);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(1);
  });

  it('unsubscribe acks a handler that finishes while it waits', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    let release: (value: 'ack') => void = () => {};
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribing = queue.unsubscribe('jobs', {
      consumerGroup: 'billing',
    });
    release('ack');
    await unsubscribing;
    const commands = FakeRedis.instances[0];
    expect(commands?.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '4-1'],
    ]);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(1);
    await queue.stop();
  });

  it('a handler that unsubscribes its own subscription is not waited for', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 3000,
    });
    await queue.start();
    let finished = false;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => {
        await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
        finished = true;
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(true);
    const commands = FakeRedis.instances[0];
    expect(commands?.calls.some((call) => call[0] === 'xack')).toBe(false);
    await queue.stop();
  });

  it('a handler that calls stop is not waited for', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 3000,
    });
    await queue.start();
    let finished = false;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => {
        await queue.stop();
        finished = true;
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(true);
    expect(queue.state).toBe('stopped');
  });

  it('parks a publish cut short by stop with outcome unknown', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const quarantine = {
      async park(input: ParkInput) {
        parked.push(input);
        return { id: 'q1' };
      },
    };
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
      quarantine,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.failXadd = true;
    await queue.publish('jobs', { n: 0 }).catch(() => undefined);
    commands.failXadd = false;
    commands.stalled = true;
    const publishing = queue.publish('jobs', { n: 1 });
    publishing.catch(() => undefined);
    const stopping = queue.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stopping;
    await expect(publishing).rejects.toMatchObject({
      code: 'StoppedBeforeReply',
    });
    expect(parked.map((item) => item.context)).toEqual([
      { adapter: 'redis' },
      { adapter: 'redis', outcome: 'unknown' },
    ]);
    expect(parked[1]).toMatchObject({
      operation: 'publish',
      payload: { n: 1 },
      error: { code: 'StoppedBeforeReply' },
    });
  });

  it('stopTimeoutMs defaults to 10000 whatever visibilityMs is', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 60_000,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.stalled = true;
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(9999);
    expect(stopped()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped()).toBe(true);
  });

  it('logs a background command that stop cut short at warn', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.stalled = true;
    const stopping = queue.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stopping;
    expect(logs.calls).toEqual([
      [
        'warn',
        'queue: stop() stopped waiting before Redis replied to the consumer release. Redis may or may not have run it.',
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
          code: 'StoppedBeforeReply',
        },
      ],
    ]);
  });

  it('stop armed on a timer inside a handler still waits for and acks a later handler', async () => {
    // Real timers: a fake timer runs its callback outside the handler's async context.
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    let release: (value: 'ack') => void = () => {};
    let stopping: Promise<void> | undefined;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async (message) => {
        if (message.id === '4-1') {
          setTimeout(() => {
            stopping = queue.stop();
          }, 50);
          return 'ack';
        }
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:jobs',
        [
          ['4-1', ['payload', '{}']],
          ['4-2', ['payload', '{}']],
        ],
      ],
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!stopping) throw new Error('stop was not called');
    const stopped = settledFlag(stopping);
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped()).toBe(false);
    release('ack');
    await stopping;
    const commands = FakeRedis.instances[0];
    expect(commands?.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '4-1'],
      ['xack', 'hexok:queue:jobs', 'billing', '4-2'],
    ]);
  });

  it('unsubscribe warns when it stops waiting for a handler and leaves the consumer', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
      logger: logs.sink,
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () => new Promise(() => {}),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribing = queue.unsubscribe('jobs', {
      consumerGroup: 'billing',
    });
    await vi.advanceTimersByTimeAsync(500);
    await unsubscribing;
    expect(logs.calls).toEqual([
      [
        'warn',
        'queue: unsubscribe() stopped waiting for handlers after 500ms. The consumer is left for maintain().',
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
          consumer: expect.stringMatching(/^hexok:/),
          reason: 'timeout',
        },
      ],
    ]);
    expect(queue.keptConsumers).toEqual([
      {
        topic: 'jobs',
        group: 'billing',
        consumer: expect.stringMatching(/^hexok:/),
        reason: 'timeout',
      },
    ]);
    await queue.stop();
  });

  describe('a kept consumer', () => {
    function keptWarnings(logs: ReturnType<typeof recordingLogger>) {
      return logs.calls.filter((call) => call[0] === 'warn');
    }

    function expectKept(
      queue: InstanceType<typeof RedisQueue>,
      logs: ReturnType<typeof recordingLogger>,
      caller: string,
      reason: string,
    ): void {
      const kept = {
        topic: 'jobs',
        group: 'billing',
        consumer: expect.stringMatching(/^hexok:/),
        reason,
      };
      expect(queue.keptConsumers).toEqual([kept]);
      expect(keptWarnings(logs)).toEqual([
        [
          'warn',
          expect.stringContaining(`queue: ${caller}`),
          { adapter: 'queue', connection: 'commands', ...kept },
        ],
      ]);
    }

    async function started(stopTimeoutMs = 500) {
      const logs = recordingLogger();
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
        stopTimeoutMs,
        logger: logs.sink,
      });
      await queue.start();
      const commands = FakeRedis.instances.at(-1);
      if (!commands) throw new Error('missing commands client');
      return { logs, queue, commands };
    }

    /** The doorbell is the newest client once `subscribe()` resolves. */
    function deliverOne(id: string): void {
      deliver(FakeRedis.instances.at(-1), [
        ['hexok:queue:jobs', [[id, ['payload', '{}']]]],
      ]);
    }

    it.each([
      ['unsubscribe()', 'unsubscribe'],
      ['stop()', 'stop'],
    ] as const)(
      '%s called from its own handler warns inflight',
      async (caller, method) => {
        const { logs, queue } = await started();
        let finish = () => {};
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        await subscribe(queue, 'jobs', {
          consumerGroup: 'billing',
          handler: async () => {
            await (method === 'stop'
              ? queue.stop()
              : queue.unsubscribe('jobs', { consumerGroup: 'billing' }));
            finish();
          },
        });
        deliverOne('1-1');
        await finished;
        expectKept(queue, logs, caller, 'inflight');
        await queue.stop();
      },
    );

    it.each([
      ['unsubscribe()', 'unsubscribe'],
      ['stop()', 'stop'],
    ] as const)(
      '%s warns not_ready when the commands client is not ready',
      async (caller, method) => {
        const { logs, queue, commands } = await started();
        await subscribe(queue, 'jobs', {
          consumerGroup: 'billing',
          handler: async () => 'ack',
        });
        commands.status = 'reconnecting';
        await (method === 'stop'
          ? queue.stop()
          : queue.unsubscribe('jobs', { consumerGroup: 'billing' }));
        expectKept(queue, logs, caller, 'not_ready');
        expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
        commands.status = 'ready';
        await queue.stop();
      },
    );

    it.each([
      ['unsubscribe()', 'unsubscribe'],
      ['stop()', 'stop'],
    ] as const)(
      '%s warns pending when the script keeps a consumer that owns an entry',
      async (caller, method) => {
        const { logs, queue, commands } = await started();
        await subscribe(queue, 'jobs', {
          consumerGroup: 'billing',
          handler: async () => 'ack',
        });
        commands.xpending = () => Promise.resolve([['1-1', 'c', 1, 1]]);
        await (method === 'stop'
          ? queue.stop()
          : queue.unsubscribe('jobs', { consumerGroup: 'billing' }));
        expectKept(queue, logs, caller, 'pending');
        await queue.stop();
      },
    );

    it('stop() warns timeout when it stops waiting for a handler', async () => {
      vi.useFakeTimers();
      const { logs, queue } = await started();
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        handler: () => new Promise(() => {}),
      });
      deliverOne('1-1');
      await vi.advanceTimersByTimeAsync(0);
      const stopping = queue.stop();
      await vi.advanceTimersByTimeAsync(500);
      await stopping;
      expectKept(queue, logs, 'stop()', 'timeout');
    });

    it('keptConsumers holds the newest 1,000, and the log records every one', async () => {
      const { logs, queue, commands } = await started();
      commands.status = 'reconnecting';
      const keepOne = async () => {
        await subscribe(queue, 'jobs', {
          consumerGroup: 'billing',
          handler: async () => 'ack',
        });
        await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
      };

      await keepOne();
      const first = queue.keptConsumers[0];
      for (let kept = 1; kept < 1000; kept++) await keepOne();
      expect(queue.keptConsumers).toHaveLength(1000);
      expect(queue.keptConsumers[0]).toBe(first);

      await keepOne();
      expect(queue.keptConsumers).toHaveLength(1000);
      expect(queue.keptConsumers).not.toContain(first);
      expect(keptWarnings(logs).at(-1)?.[2]).toMatchObject({
        consumer: queue.keptConsumers.at(-1)?.consumer,
      });
      expect(keptWarnings(logs)).toHaveLength(1001);
      await queue.stop();
    });

    it('stays silent for a consumer that was removed, and start() clears the list', async () => {
      const { logs, queue } = await started();
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        handler: async () => 'ack',
      });
      await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
      expect(queue.keptConsumers).toEqual([]);
      expect(keptWarnings(logs)).toEqual([]);

      const commands = FakeRedis.instances.at(-2);
      if (!commands) throw new Error('missing commands client');
      commands.status = 'reconnecting';
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        handler: async () => 'ack',
      });
      await queue.stop();
      expect(queue.keptConsumers).toHaveLength(1);
      await queue.start();
      expect(queue.keptConsumers).toEqual([]);
      await queue.stop();
    });
  });

  it('a recovery tick is skipped while the previous one runs', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
      stopTimeoutMs: 100,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.holdAutoclaim = true;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(
      commands.calls.filter((call) => call[0] === 'xautoclaim'),
    ).toHaveLength(1);
    const stopping = queue.stop();
    await vi.advanceTimersByTimeAsync(100);
    await stopping;
  });

  it('recovery accepts the deleted ids Redis 7 returns as a third element', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      visibilityMs: 1000,
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.autoclaimReplies = [
      ['0-0', [['3-1', ['payload', '{"n":1}']]], ['2-9']],
    ];
    const handled: string[] = [];
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async (message) => {
        handled.push(message.id);
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(handled).toEqual(['3-1']);
    expect(commands.scripts).not.toContain(ackDeletedScript);
    expect(logs.calls).toEqual([]);
    await queue.stop();
  });

  it('state follows start and stop, and a failed start returns to idle', async () => {
    FakeRedis.initialStatus = 'connecting';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    expect(queue.state).toBe('idle');
    const starting = queue.start();
    expect(queue.state).toBe('starting');
    FakeRedis.instances[0]?.becomeReady();
    await starting;
    expect(queue.state).toBe('ready');
    const stopping = queue.stop();
    expect(queue.state).toBe('stopping');
    await stopping;
    expect(queue.state).toBe('stopped');

    const failed = queue.start();
    FakeRedis.instances[1]?.emit('end');
    await expect(failed).rejects.toMatchObject({ code: 'EndedBeforeReady' });
    expect(queue.state).toBe('idle');
  });

  it('a call while start is pending says start has not finished', async () => {
    FakeRedis.initialStatus = 'connecting';
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    const starting = queue.start();
    const publishing = queue.publish('jobs', { n: 1 });
    await expect(publishing).rejects.toBeInstanceOf(LifecycleError);
    await expect(publishing).rejects.toMatchObject({
      code: 'Starting',
      message: expect.stringContaining('start() has not finished'),
    });
    await expect(queue.maintain()).rejects.toMatchObject({ code: 'Starting' });
    FakeRedis.instances[0]?.becomeReady();
    await starting;
    await queue.stop();
  });

  it('subscribe rejects with StoppedBeforeReply when its group create never settles', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.holdCreate = true;
    const subscribing = subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    subscribing.catch(() => undefined);
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(500);
    expect(stopped()).toBe(true);
    await expect(subscribing).rejects.toMatchObject({
      code: 'StoppedBeforeReply',
    });
    expect(FakeRedis.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unsubscribe resolves within stopTimeoutMs when Redis stops answering the release', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
      logger: logs.sink,
    });
    await queue.start();
    // The age trim interval belongs to the started queue.
    const timers = vi.getTimerCount();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.stalled = true;
    const unsubscribed = settledFlag(
      queue.unsubscribe('jobs', { consumerGroup: 'billing' }),
    );
    await vi.advanceTimersByTimeAsync(499);
    expect(unsubscribed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(unsubscribed()).toBe(true);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(1);
    expect(logs.calls).toEqual([
      [
        'error',
        expect.objectContaining({
          message: expect.stringContaining('stopped waiting for Redis'),
        }),
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          group: 'billing',
        },
      ],
    ]);
    expect(vi.getTimerCount()).toBe(timers);
    commands.stalled = false;
    await queue.stop();
  });

  it('unsubscribe resolves within stopTimeoutMs while a handler never returns, and keeps the consumer', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
    });
    await queue.start();
    const timers = vi.getTimerCount();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: () => new Promise(() => {}),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['4-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    const unsubscribed = settledFlag(
      queue.unsubscribe('jobs', { consumerGroup: 'billing' }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(unsubscribed()).toBe(true);
    const commands = FakeRedis.instances[0];
    expect(commands?.calls.some((call) => call[0] === 'eval')).toBe(false);
    expect(vi.getTimerCount()).toBe(timers);
    await queue.stop();
  });

  it('unsubscribe of the last subscription ends a doorbell read on a reconnecting client', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const doorbell = FakeRedis.instances[1];
    if (!doorbell) throw new Error('missing doorbell client');
    doorbell.ring(null);
    doorbell.goOffline();
    await new Promise((resolve) => setImmediate(resolve));
    expect(doorbell.calls.filter((call) => call[0] === 'xread')).toHaveLength(
      2,
    );
    await expect(
      promptly(queue.unsubscribe('jobs', { consumerGroup: 'billing' })),
    ).resolves.toBe('settled');
    expect(doorbell.calls).toContainEqual(['disconnect']);
    expect(callsOf(FakeRedis.instances[0], 'DELCONSUMER')).toHaveLength(1);
    await queue.stop();
  });

  it('the release script reply means removed, kept, gone, or a failure', async () => {
    const replies: unknown[] = [1, 0, -1, 'OK'];
    const commands = {
      eval: async () => replies.shift(),
    } as unknown as import('ioredis').Redis;
    await expect(releaseConsumer(commands, 'k', 'g', 'c')).resolves.toBe(
      'removed',
    );
    await expect(releaseConsumer(commands, 'k', 'g', 'c')).resolves.toBe(
      'kept',
    );
    await expect(releaseConsumer(commands, 'k', 'g', 'c')).resolves.toBe(
      'gone',
    );
    await expect(releaseConsumer(commands, 'k', 'g', 'c')).rejects.toThrow(
      'queue: the consumer release script replied unexpectedly',
    );
  });

  it('maintain keeps and does not report a consumer that took a pending entry after XINFO', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    scriptStream(commands, 'hexok:queue:jobs', {
      length: 1,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, 'hexok:queue:jobs', {
      name: 'billing',
      consumers: 1,
      pending: 0,
      lastDeliveredId: old,
    });
    scriptConsumer(commands, 'hexok:queue:jobs', 'billing', {
      name: 'hexok:1:abc',
      pending: 0,
      idle: 50_000,
    });
    commands.pendingByConsumer.set('hexok:1:abc', [
      ['7-1', 'hexok:1:abc', 1, 1],
    ]);

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      idleConsumerMs: 1000,
      dropIdleGroups: { idleMs: 1000 },
      dropIdleStreams: { idleMs: 1000 },
    });

    expect(commands.calls).toContainEqual([
      'eval',
      1,
      'hexok:queue:jobs',
      'billing',
      'hexok:1:abc',
    ]);
    expect(callsOf(commands, 'DELCONSUMER')).toHaveLength(0);
    expect(report.consumersRemoved).toEqual([]);
    expect(report.groupsDestroyed).toEqual([]);
    expect(report.streamsDeleted).toEqual([]);
    expect(callsOf(commands, 'DESTROY')).toHaveLength(0);
    await queue.stop();
  });

  it('maintain keeps and does not report a group that gained a consumer after XINFO', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const key = 'hexok:queue:jobs';
    scriptStream(commands, key, {
      length: 1,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, key, {
      name: 'billing',
      consumers: 0,
      pending: 0,
      lastDeliveredId: old,
    });
    commands.scriptXinfo.set(['CONSUMERS', key, 'billing'].join('\0'), [
      ['name', 'hexok:2:new', 'pending', 0, 'idle', 0],
    ]);

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      dropIdleGroups: { idleMs: 1000 },
      dropIdleStreams: { idleMs: 1000 },
    });

    expect(callsOf(commands, 'DESTROY')).toHaveLength(0);
    expect(commands.calls.some((call) => call[0] === 'del')).toBe(false);
    expect(report.groupsDestroyed).toEqual([]);
    expect(report.streamsDeleted).toEqual([]);
    await queue.stop();
  });

  it.each([true, false])(
    'maintain keeps a group with unread entries and reports it as skipped, dry run %s',
    async (dryRun) => {
      const now = Date.now();
      const old = `${now - 60_000}-0`;
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
      });
      await queue.start();
      const commands = FakeRedis.instances[0];
      if (!commands) throw new Error('missing commands client');
      const key = 'hexok:queue:jobs';
      scriptStream(commands, key, {
        length: 2,
        lastGeneratedId: old,
        groups: 1,
        firstId: old,
      });
      scriptGroup(commands, key, {
        name: 'billing',
        consumers: 0,
        pending: 0,
        lastDeliveredId: old,
      });
      commands.unread.add(key);

      const report = await queue.maintain({
        dryRun,
        topics: ['jobs'],
        dropIdleGroups: { idleMs: 1000 },
        dropIdleStreams: { idleMs: 1000 },
      });

      expect(commands.calls).toContainEqual([
        'xrange',
        key,
        `(${old}`,
        '+',
        'COUNT',
        1,
      ]);
      expect(callsOf(commands, 'DESTROY')).toHaveLength(0);
      expect(commands.scripts).toEqual([]);
      expect(commands.calls.some((call) => call[0] === 'del')).toBe(false);
      expect(report.groupsDestroyed).toEqual([]);
      expect(report.streamsDeleted).toEqual([]);
      expect(report.skipped).toEqual([
        { key, reason: 'unread-entries', group: 'billing' },
      ]);
      await queue.stop();
    },
  );

  it('maintain keeps and reports a group that got an entry after the check', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const key = 'hexok:queue:jobs';
    scriptStream(commands, key, {
      length: 1,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, key, {
      name: 'billing',
      consumers: 0,
      pending: 0,
      lastDeliveredId: old,
    });
    // XRANGE finds nothing, then an entry arrives before the script runs.
    const xrange = commands.xrange.bind(commands);
    commands.xrange = async (...args: unknown[]) => {
      const found = await xrange(...args);
      commands.unread.add(key);
      return found;
    };

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      dropIdleGroups: { idleMs: 1000 },
    });

    expect(commands.scripts).toEqual([destroyIdleGroupScript]);
    expect(callsOf(commands, 'DESTROY')).toHaveLength(0);
    expect(report.groupsDestroyed).toEqual([]);
    expect(report.skipped).toEqual([
      { key, reason: 'unread-entries', group: 'billing' },
    ]);
    await queue.stop();
  });

  it('maintain keeps and does not report a stream that gained a group after XINFO', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const key = 'hexok:queue:jobs';
    scriptStream(commands, key, {
      length: 0,
      lastGeneratedId: old,
      groups: 0,
    });
    commands.scriptXinfo.set(['GROUPS', key].join('\0'), [
      ['name', 'mail', 'consumers', 0, 'pending', 0],
    ]);

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      dropIdleStreams: { idleMs: 1000 },
    });

    expect(commands.calls.some((call) => call[0] === 'del')).toBe(false);
    expect(report.streamsDeleted).toEqual([]);
    await queue.stop();
  });

  it('maintain does not report or log what another run removed first', async () => {
    const now = Date.now();
    const old = `${now - 60_000}-0`;
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const key = 'hexok:queue:jobs';
    scriptStream(commands, key, {
      length: 1,
      lastGeneratedId: old,
      groups: 1,
      firstId: old,
    });
    scriptGroup(commands, key, {
      name: 'billing',
      consumers: 1,
      pending: 0,
      lastDeliveredId: old,
    });
    scriptConsumer(commands, key, 'billing', {
      name: 'hexok:1:abc',
      pending: 0,
      idle: 50_000,
    });
    commands.gone.add(key);

    const report = await queue.maintain({
      dryRun: false,
      topics: ['jobs'],
      idleConsumerMs: 1000,
      dropIdleGroups: { idleMs: 1000 },
      dropIdleStreams: { idleMs: 1000 },
    });

    expect(commands.scripts).toEqual([
      releaseConsumerScript,
      destroyIdleGroupScript,
      deleteIdleStreamScript,
    ]);
    expect(report.consumersRemoved).toEqual([]);
    expect(report.groupsDestroyed).toEqual([]);
    expect(report.streamsDeleted).toEqual([]);
    expect(logs.calls).toEqual([]);
    await queue.stop();
  });

  it('maintain rejects with StoppedBeforeReply when stop cuts it short, and logs nothing', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      stopTimeoutMs: 500,
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.stalled = true;
    const maintaining = queue.maintain({ topics: ['jobs', 'other'] });
    maintaining.catch(() => undefined);
    const stopping = queue.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stopping;
    await expect(maintaining).rejects.toMatchObject({
      code: 'StoppedBeforeReply',
    });
    expect(commands.calls.filter((call) => call[0] === 'xinfo')).toHaveLength(
      1,
    );
    expect(logs.calls).toEqual([]);
  });

  it('rejects a bad maxDeliveries before creating the group', async () => {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    for (const maxDeliveries of [0, -1, 1.5]) {
      await expect(
        queue.subscribe('jobs', {
          consumerGroup: 'billing',
          maxDeliveries,
          handler: async () => 'ack',
        }),
      ).rejects.toThrow(
        'queue: maxDeliveries must be a positive integer or "unlimited"',
      );
    }
    expect(commands.calls.some((call) => call[0] === 'xgroup')).toBe(false);
    await queue.stop();
  });

  it('acks and parks a throw on the last delivery', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    const seen: number[] = [];
    const thrown = Object.assign(new Error('smtp down'), {
      code: 'Unavailable',
      catalog: 'email',
    });
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 1,
      handler: async (message) => {
        seen.push(message.deliveries);
        throw thrown;
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-1', ['payload', '{"n":1}']]]],
    ]);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(1);
    });
    expect(seen).toEqual([1]);
    expect(parked[0]).toMatchObject({
      source: 'queue',
      operation: 'deliver',
      subject: 'jobs:9-1',
      attempts: 1,
      payload: { reason: 'deliveries-exhausted', payload: { n: 1 } },
      error: {
        name: 'Error',
        message: 'queue: deliveries exhausted',
        code: 'Unavailable',
        catalog: 'email',
      },
    });
    expect(textOf(parked)).not.toContain('smtp down');
    expect(commands.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '9-1'],
    ]);
    expect(logs.calls).toContainEqual([
      'error',
      thrown,
      { adapter: 'queue', topic: 'jobs', group: 'billing', id: '9-1' },
    ]);
    expect(logs.calls).toContainEqual([
      'error',
      new Error('queue: deliveries exhausted'),
      {
        adapter: 'queue',
        topic: 'jobs',
        group: 'billing',
        id: '9-1',
        deliveries: 1,
      },
    ]);
    await queue.stop();
  });

  it('leaves a retry pending while deliveries remain', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 2,
      handler: async () => 'retry',
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-2', ['payload', '{}']]]],
    ]);
    await vi.waitFor(() => {
      expect(commands.calls.some((call) => call[0] === 'xpending')).toBe(true);
    });
    expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    expect(parked).toEqual([]);
    await queue.stop();
  });

  it('does not call the handler when the count is already past the ceiling', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.pendingById.set('9-3', [['9-3', 'consumer', 0, 2]]);
    let calls = 0;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 1,
      handler: async () => {
        calls += 1;
        return 'ack';
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-3', ['payload', '{"n":3}']]]],
    ]);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(1);
    });
    expect(calls).toBe(0);
    expect(parked[0]).toMatchObject({
      attempts: 2,
      error: { name: 'Error', message: 'queue: deliveries exhausted' },
    });
    expect(commands.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '9-3'],
    ]);
    expect(logs.calls).toContainEqual([
      'error',
      new Error('queue: deliveries exhausted'),
      {
        adapter: 'queue',
        topic: 'jobs',
        group: 'billing',
        id: '9-3',
        deliveries: 2,
      },
    ]);
    await queue.stop();
  });

  it('acks ack, void, and drop on the last delivery without parking', async () => {
    for (const returned of ['ack', 'drop', undefined] as const) {
      vi.useFakeTimers();
      const parked: ParkInput[] = [];
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: 'redis://127.0.0.1:6379',
        quarantine: {
          async park(input: ParkInput) {
            parked.push(input);
            return { id: 'q1' };
          },
        },
      });
      await queue.start();
      const commands = FakeRedis.instances[0];
      if (!commands) throw new Error('missing commands client');
      commands.pendingById.set('9-4', [['9-4', 'consumer', 0, 2]]);
      await subscribe(queue, 'jobs', {
        consumerGroup: 'billing',
        maxDeliveries: 2,
        handler: async () => returned,
      });
      deliver(FakeRedis.instances[1], [
        ['hexok:queue:jobs', [['9-4', ['payload', '{}']]]],
      ]);
      await vi.waitFor(() => {
        expect(commands.calls.some((call) => call[0] === 'xack')).toBe(true);
      });
      expect(parked).toEqual([]);
      await queue.stop();
      FakeRedis.instances.length = 0;
    }
  });

  it('drops a throw when onError is drop, even at the ceiling', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 1,
      onError: 'drop',
      handler: async () => {
        throw new Error('nope');
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-5', ['payload', '{}']]]],
    ]);
    await vi.waitFor(() => {
      expect(commands.calls.some((call) => call[0] === 'xack')).toBe(true);
    });
    expect(parked).toEqual([]);
    await queue.stop();
  });

  it('keeps retrying an unlimited subscription past a high count', async () => {
    vi.useFakeTimers();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.pendingById.set('9-6', [['9-6', 'consumer', 0, 40]]);
    const seen: number[] = [];
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async (message) => {
        seen.push(message.deliveries);
        return 'retry';
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-6', ['payload', '{}']]]],
    ]);
    await vi.waitFor(() => {
      expect(seen).toEqual([40]);
    });
    expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    await queue.stop();
  });

  it('parks a sensitive give-up without the payload', async () => {
    vi.useFakeTimers();
    const parked: ParkInput[] = [];
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      quarantine: {
        async park(input: ParkInput) {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    await queue.start();
    await subscribe(queue, 'codes', {
      consumerGroup: 'sms',
      maxDeliveries: 1,
      handler: async () => {
        throw new Error('nope');
      },
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:codes',
        [['9-7', ['payload', '{"code":"SECRET"}', 'sensitive', '1']]],
      ],
    ]);
    await vi.waitFor(() => {
      expect(parked).toHaveLength(1);
    });
    expect(parked[0]?.payload).toEqual({
      reason: 'deliveries-exhausted',
      sensitive: true,
    });
    expect(textOf(parked)).not.toContain('SECRET');
    await queue.stop();
  });

  it('acks a give-up when no sink is configured and still logs it', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 1,
      handler: async () => 'retry',
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-8', ['payload', '{}']]]],
    ]);
    await vi.waitFor(() => {
      expect(commands.calls.some((call) => call[0] === 'xack')).toBe(true);
    });
    expect(logs.calls).toContainEqual([
      'error',
      new Error('queue: deliveries exhausted'),
      {
        adapter: 'queue',
        topic: 'jobs',
        group: 'billing',
        id: '9-8',
        deliveries: 1,
      },
    ]);
    await queue.stop();
  });

  it('does not run or ack an entry whose delivery count is missing', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      logger: logs.sink,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    commands.pendingById.set('9-9', []);
    let calls = 0;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 5,
      handler: async () => {
        calls += 1;
        return 'ack';
      },
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['9-9', ['payload', '{}']]]],
    ]);
    await vi.waitFor(() => {
      expect(logs.calls).toContainEqual([
        'error',
        new Error('queue: delivery count missing'),
        { adapter: 'queue', topic: 'jobs', group: 'billing', id: '9-9' },
      ]);
    });
    expect(calls).toBe(0);
    expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    await queue.stop();
  });
});

describe('RedisQueue delayed entries, retry results, and slots', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeRedis.instances.length = 0;
  });

  async function started(
    config: Partial<ConstructorParameters<typeof RedisQueue>[0]> = {},
  ) {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      ...config,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    return { queue, commands };
  }

  it('adds a delayed publish with a script timed by Redis and a unique member, and does not XADD', async () => {
    const { queue, commands } = await started();
    const first = await queue.publish('jobs', { n: 1 }, { delayMs: 5000 });
    const second = await queue.publish(
      'jobs',
      { n: 1 },
      { delayMs: 4999.2, sensitive: true },
    );
    expect(commands.scripts).toEqual([
      addDelayedScript,
      cleanTopicScript,
      addDelayedScript,
    ]);
    expect(
      commands.calls.filter((call) => call[0] === 'eval' && call[1] === 1),
    ).toEqual([
      ['eval', 1, 'hexok:queue-delayed:jobs', 5000, `${first}:0:0::{"n":1}`],
      ['eval', 1, 'hexok:queue-delayed:jobs', 5000, `${second}:1:0::{"n":1}`],
    ]);
    expect(first).not.toBe(second);
    expect(commands.calls.some((call) => call[0] === 'xadd')).toBe(false);
    await queue.publish('jobs', { n: 2 }, { delayMs: 0 });
    expect(commands.calls.filter((call) => call[0] === 'xadd')).toHaveLength(1);
    await queue.stop();
  });

  it('rejects a delayMs that is negative or not finite before encoding', async () => {
    const encode = vi.fn((payload: unknown) => JSON.stringify(payload));
    const { queue, commands } = await started({ encode });
    for (const delayMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(queue.publish('jobs', {}, { delayMs })).rejects.toThrow(
        'queue: delayMs must be a finite number, zero or more',
      );
    }
    expect(encode).not.toHaveBeenCalled();
    expect(commands.calls.some((call) => call[0] === 'eval')).toBe(false);
    await queue.stop();
  });

  it('scrubs a failed delayed add of the member, and parks it like a failed XADD', async () => {
    const parked: ParkInput[] = [];
    const { queue, commands } = await started({
      quarantine: {
        park: async (input) => {
          parked.push(input);
          return { id: 'q1' };
        },
      },
    });
    commands.failAddDelayed = true;
    const error: unknown = await queue
      .publish('jobs', { secret: 'abc' }, { delayMs: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(textOf(error)).not.toContain('abc');
    expect(error).toMatchObject({
      name: 'ReplyError',
      message: 'delayed add failed',
    });
    expect(parked[0]).toMatchObject({
      source: 'queue',
      operation: 'publish',
      subject: 'jobs',
      payload: { secret: 'abc' },
      error: { name: 'ReplyError', message: 'delayed add failed' },
    });
    await queue
      .publish('jobs', { secret: 'abc' }, { delayMs: 10, sensitive: true })
      .catch(() => {});
    expect(parked[1]).toMatchObject({
      payload: { sensitive: true },
      error: { name: 'ReplyError', message: 'queue: ZADD failed' },
    });
    expect(textOf(parked[1])).not.toContain('abc');
    await queue.stop();
  });

  it('runs the promote script every promoteMs, with the saved choices', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started({ promoteMs: 250 });
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => {},
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(
      commands.scripts.filter((script) => script === promoteDueScript),
    ).toHaveLength(2);
    const evals = commands.calls.filter((call) => call[0] === 'eval');
    expect(evals[0]).toEqual([
      'eval',
      3,
      'hexok:queue-delayed:jobs',
      'hexok:queue:jobs',
      'hexok:queue:',
      1000,
      'jobs',
    ]);
    await queue.stop();
    const after = commands.calls.filter((call) => call[0] === 'eval').length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(commands.calls.filter((call) => call[0] === 'eval')).toHaveLength(
      after,
    );
  });

  it('a retry result acks and adds the replacement in one script, without XACK', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started();
    const results = [
      { retryInMs: 1500 },
      { retryInMs: 20.2, payload: { attempt: 2 } },
    ];
    await subscribe<{ attempt: number }>(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => results.shift(),
    });
    const blocking = FakeRedis.instances[1];
    deliver(blocking, [
      [
        'hexok:queue:jobs',
        [
          ['5-1', ['payload', '{"attempt":1}']],
          ['5-2', ['payload', '{"attempt":1}', 'sensitive', '1']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    const retries = commands.calls.filter((call) => call[0] === 'eval');
    expect(retries.map((call) => call.slice(0, 7))).toEqual([
      [
        'eval',
        2,
        'hexok:queue:jobs',
        'hexok:queue-delayed:jobs',
        'billing',
        '5-1',
        1500,
      ],
      [
        'eval',
        2,
        'hexok:queue:jobs',
        'hexok:queue-delayed:jobs',
        'billing',
        '5-2',
        21,
      ],
    ]);
    expect(String(retries[0]?.[7])).toMatch(
      /^[0-9a-f-]{36}\.1:0:7:billing:\{"attempt":1\}$/,
    );
    expect(String(retries[1]?.[7])).toMatch(
      /^[0-9a-f-]{36}\.1:1:7:billing:\{"attempt":2\}$/,
    );
    expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    await queue.stop();
  });

  it('a bad retryInMs counts as a handler throw and follows onError', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const { queue, commands } = await started({ logger: logs.sink });
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      onError: 'drop',
      handler: async () => ({ retryInMs: -5 }),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['6-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(commands.scripts).not.toContain(retryLaterScript);
    expect(commands.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '6-1'],
    ]);
    expect(logs.calls[0]?.[1]).toMatchObject({
      message: 'queue: retryInMs must be a finite number, zero or more',
    });
    await queue.stop();
  });

  it('acks a retry replacement that names another group without calling the handler', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started();
    const seen: string[] = [];
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async ({ id }) => {
        seen.push(id);
      },
    });
    deliver(FakeRedis.instances[1], [
      [
        'hexok:queue:jobs',
        [
          ['8-1', ['payload', '{}', 'group', 'email']],
          ['8-2', ['payload', '{}', 'group', 'billing']],
          ['8-3', ['payload', '{}']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['8-2', '8-3']);
    expect(commands.calls.filter((call) => call[0] === 'xack')).toEqual([
      ['xack', 'hexok:queue:jobs', 'billing', '8-1'],
      ['xack', 'hexok:queue:jobs', 'billing', '8-2'],
      ['xack', 'hexok:queue:jobs', 'billing', '8-3'],
    ]);
    await queue.stop();
  });

  it('logs an error once promote runs have been held at the mark for a minute, then every minute', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const { queue, commands } = await started({
      logger: logs.sink,
      promoteMs: 1000,
    });
    commands.promoteReply = -1;
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => {},
    });
    const held = () =>
      logs.calls.filter(
        (call) =>
          call[0] === 'error' &&
          call[1] instanceof Error &&
          call[1].message.includes('back-pressure mark'),
      );
    // The first held run is at 1 s, so the log is due at 61 s.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(held()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(held()).toEqual([
      [
        'error',
        new Error(
          'queue: delayed entries are waiting because the stream is at its back-pressure mark, 90% of maxLen',
        ),
        {
          adapter: 'queue',
          connection: 'commands',
          topic: 'jobs',
          heldMs: 60_000,
        },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(held()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(held()).toHaveLength(2);
    // A run that moves entries ends the hold, and the next hold starts its own minute.
    commands.promoteReply = 0;
    await vi.advanceTimersByTimeAsync(1000);
    commands.promoteReply = -1;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(held()).toHaveLength(2);
    await queue.stop();
  });

  it('logs a failed retry script without the payload and leaves the entry pending', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const { queue, commands } = await started({ logger: logs.sink });
    commands.retryReply = 'unexpected';
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => ({ retryInMs: 10, payload: { secret: 'abc' } }),
    });
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['7-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.calls).toEqual([
      [
        'error',
        expect.objectContaining({
          message: 'queue: the retry script replied unexpectedly',
        }),
        expect.objectContaining({ topic: 'jobs', group: 'billing', id: '7-1' }),
      ],
    ]);
    expect(textOf(logs.calls)).not.toContain('abc');
    expect(commands.calls.some((call) => call[0] === 'xack')).toBe(false);
    await queue.stop();
  });

  it('rejects a concurrency that is not a positive integer before creating the group', async () => {
    const { queue, commands } = await started();
    for (const concurrency of [0, -1, 1.5, Number.NaN]) {
      await expect(
        queue.subscribe('jobs', {
          consumerGroup: 'billing',
          maxDeliveries: 'unlimited',
          concurrency,
          handler: async () => {},
        }),
      ).rejects.toThrow('queue: concurrency must be a positive integer');
    }
    expect(callsOf(commands, 'CREATE')).toEqual([]);
    await queue.stop();
  });

  it('a read asks only for free slots, reads again when one frees, and runs up to concurrency handlers at once', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started({ batch: 10 });
    const release: Array<() => void> = [];
    let running = 0;
    let most = 0;
    await queue.subscribe('jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 'unlimited',
      concurrency: 3,
      handler: async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => release.push(resolve));
        running -= 1;
      },
    });
    const doorbell = FakeRedis.instances[1];
    const counts = () =>
      commands.calls
        .filter((call) => call[0] === 'xreadgroup')
        .map((call) => call[5]);
    // subscribe() reads once, for entries already waiting.
    expect(counts()).toEqual([3]);
    deliver(doorbell, [
      [
        'hexok:queue:jobs',
        [
          ['8-1', ['payload', '{}']],
          ['8-2', ['payload', '{}']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(running).toBe(2);
    // A short read means the stream is drained, so it does not read again.
    expect(counts()).toEqual([3, 3]);
    deliver(doorbell, [
      [
        'hexok:queue:jobs',
        [
          ['8-3', ['payload', '{}']],
          ['8-4', ['payload', '{}']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    // One slot is free, so the read asks for one, and 8-4 stays in the stream.
    expect(running).toBe(3);
    expect(counts()).toEqual([3, 3, 1]);
    expect(commands.unreadBy('hexok:queue:jobs', 'billing')).toEqual([
      ['8-4', ['payload', '{}']],
    ]);
    // The read was full, so the freed slot reads again without a ring.
    release.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(counts()).toEqual([3, 3, 1, 1]);
    expect(commands.unreadBy('hexok:queue:jobs', 'billing')).toEqual([]);
    expect(running).toBe(3);
    expect(most).toBe(3);
    const stopped = settledFlag(queue.stop());
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped()).toBe(false);
    for (const done of release.splice(0)) done();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped()).toBe(true);
    // A slot freed during stop() does not read.
    expect(counts()).toEqual([3, 3, 1, 1]);
  });

  it('recovery keeps its cursor and claims again while a full batch comes back', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started({ visibilityMs: 1000, batch: 2 });
    commands.autoclaimReplies = [
      [
        '9-3',
        [
          ['9-1', ['payload', '{}']],
          ['9-2', ['payload', '{}']],
        ],
      ],
      ['9-9', [['9-3', ['payload', '{}']]]],
      ['0-0', []],
    ];
    const handled: string[] = [];
    await queue.subscribe('jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 'unlimited',
      concurrency: 2,
      handler: async (message) => {
        handled.push(message.id);
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(handled).toEqual(['9-1', '9-2', '9-3']);
    await vi.advanceTimersByTimeAsync(500);
    const claims = commands.calls.filter((call) => call[0] === 'xautoclaim');
    // The first run claims three times, from the cursor each reply left. The next run starts over at 0-0.
    expect(claims.map((call) => call[5])).toEqual(['0-0', '9-3', '9-9', '0-0']);
    // Each claim asks for the free slots only, never more than batch.
    for (const call of claims) {
      expect(call[7]).toBeGreaterThanOrEqual(1);
      expect(call[7]).toBeLessThanOrEqual(2);
    }
    await queue.stop();
  });

  it('maintain skips delayed sets that a custom keyPrefix covers', async () => {
    const { queue, commands } = await started({
      keyPrefix: 'app:',
      delayedPrefix: 'app:delayed:',
    });
    commands.scanPages = [['0', ['app:jobs', 'app:delayed:jobs']]];
    const report = await queue.maintain();
    expect(report.scanned).toBe(1);
    expect(report.skipped).toEqual([]);
    expect(
      commands.calls.filter((call) => call[0] === 'xinfo').map((c) => c[2]),
    ).not.toContain('app:delayed:jobs');
    await queue.stop();
  });
});

describe('RedisQueue shared reader', () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeRedis.instances.length = 0;
  });

  async function started(
    config: Partial<ConstructorParameters<typeof RedisQueue>[0]> = {},
  ) {
    const queue = new RedisQueue({
      keepUnfinishedFor: 'forever',
      redis: 'redis://127.0.0.1:6379',
      ...config,
    });
    await queue.start();
    const commands = FakeRedis.instances[0];
    if (!commands) throw new Error('missing commands client');
    return { queue, commands };
  }

  function doorbellReads(doorbell: FakeRedis | undefined): unknown[][] {
    return doorbell?.calls.filter((call) => call[0] === 'xread') ?? [];
  }

  it('opens one doorbell connection for every subscription, with its own deadline in place of the caller timeouts', async () => {
    const timeouts = {
      commandTimeout: 500,
      blockingTimeout: 600,
      socketTimeout: 700,
    };
    const { queue } = await started({
      redis: { host: '127.0.0.1', ...timeouts },
    });
    for (const topic of ['jobs', 'mail', 'sms']) {
      for (const group of ['billing', 'audit']) {
        await subscribe(queue, topic, {
          consumerGroup: group,
          handler: async () => 'ack',
        });
      }
    }
    expect(FakeRedis.instances).toHaveLength(2);
    const [commands, doorbell] = FakeRedis.instances;
    expect(commands?.args[0]).toMatchObject(timeouts);
    // The default blockMs, 1000, plus the 10 s grace.
    expect(doorbell?.args[0]).toMatchObject({
      host: '127.0.0.1',
      commandTimeout: undefined,
      blockingTimeout: undefined,
      socketTimeout: 11_000,
    });
    // Each topic subscribed after the doorbell's first read joins its next one.
    doorbell?.ring(null);
    await vi.waitFor(() => {
      expect(doorbellReads(doorbell)).toHaveLength(2);
    });
    expect(doorbellReads(doorbell)[1]).toEqual([
      'xread',
      'COUNT',
      1,
      'BLOCK',
      1000,
      'STREAMS',
      'hexok:queue:jobs',
      'hexok:queue:mail',
      'hexok:queue:sms',
      '0-0',
      '0-0',
      '0-0',
    ]);
    await queue.stop();
  });

  it('one ring wakes every group on the topic, and each group handles the entry', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started();
    const handled: string[] = [];
    for (const group of ['billing', 'audit']) {
      await subscribe(queue, 'jobs', {
        consumerGroup: group,
        handler: async (message) => {
          handled.push(`${group}:${message.id}`);
        },
      });
    }
    await subscribe(queue, 'other', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const reads = () =>
      commands.calls.filter((call) => call[0] === 'xreadgroup').length;
    // subscribe() reads once per subscription.
    expect(reads()).toBe(3);
    deliver(FakeRedis.instances[1], [
      ['hexok:queue:jobs', [['2-1', ['payload', '{}']]]],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(handled.sort()).toEqual(['audit:2-1', 'billing:2-1']);
    // Each jobs group read until a short read. The other topic did not read.
    const jobsReads = commands.calls
      .filter((call) => call[0] === 'xreadgroup')
      .slice(3)
      .map((call) => [call[2], call[7]]);
    expect(jobsReads.sort()).toEqual([
      ['audit', 'hexok:queue:jobs'],
      ['audit', 'hexok:queue:jobs'],
      ['billing', 'hexok:queue:jobs'],
      ['billing', 'hexok:queue:jobs'],
    ]);
    await queue.stop();
  });

  it('moves to the stream tail before waking, so a burst rings once', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started();
    const handled: string[] = [];
    await queue.subscribe('jobs', {
      consumerGroup: 'billing',
      maxDeliveries: 'unlimited',
      concurrency: 5,
      handler: async (message) => {
        handled.push(message.id);
      },
    });
    const doorbell = FakeRedis.instances[1];
    deliver(doorbell, [
      [
        'hexok:queue:jobs',
        [
          ['5-1', ['payload', '{}']],
          ['5-2', ['payload', '{}']],
          ['5-3', ['payload', '{}']],
        ],
      ],
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(handled).toEqual(['5-1', '5-2', '5-3']);
    // XREAD replied with 5-1. The tail is 5-3, so the next read waits for an entry after it.
    expect(doorbell?.calls).toContainEqual([
      'xrevrange',
      'hexok:queue:jobs',
      '+',
      '-',
      'COUNT',
      1,
    ]);
    expect(doorbellReads(doorbell).at(-1)?.at(-1)).toBe('5-3');
    expect(doorbellReads(doorbell)).toHaveLength(2);
    // The subscribe read, then one read for the whole burst.
    expect(
      commands.calls.filter((call) => call[0] === 'xreadgroup'),
    ).toHaveLength(2);
    await queue.stop();
  });

  it('a topic subscribed while the doorbell blocks starts from its tail at subscribe', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started();
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    const doorbell = FakeRedis.instances[1];
    commands.tails.set('hexok:queue:other', '3-7');
    await subscribe(queue, 'other', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    expect(FakeRedis.instances).toHaveLength(2);
    expect(commands.calls).toContainEqual([
      'xrevrange',
      'hexok:queue:other',
      '+',
      '-',
      'COUNT',
      1,
    ]);
    // The blocked read still watches jobs alone.
    expect(doorbellReads(doorbell)).toHaveLength(1);
    expect(doorbellReads(doorbell)[0]?.slice(6)).toEqual([
      'hexok:queue:jobs',
      '0-0',
    ]);
    doorbell?.ring(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(doorbellReads(doorbell)[1]?.slice(6)).toEqual([
      'hexok:queue:jobs',
      'hexok:queue:other',
      '0-0',
      '3-7',
    ]);
    await queue.stop();
  });

  it('keeps the doorbell until the last subscription ends, and opens a new one after', async () => {
    vi.useFakeTimers();
    const { queue, commands } = await started({ promoteMs: 100 });
    for (const topic of ['jobs', 'other']) {
      await subscribe(queue, topic, {
        consumerGroup: 'billing',
        handler: async () => 'ack',
      });
    }
    const doorbell = FakeRedis.instances[1];
    await queue.unsubscribe('jobs', { consumerGroup: 'billing' });
    expect(doorbell?.calls).not.toContainEqual(['disconnect']);
    doorbell?.ring(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(doorbellReads(doorbell).at(-1)?.slice(6)).toEqual([
      'hexok:queue:other',
      '0-0',
    ]);
    await queue.unsubscribe('other', { consumerGroup: 'billing' });
    expect(doorbell?.calls).toContainEqual(['disconnect']);
    // The promote timer ends with the doorbell.
    const evals = () => commands.scripts.filter((s) => s === promoteDueScript);
    const promoted = evals().length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(evals()).toHaveLength(promoted);
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async () => 'ack',
    });
    expect(FakeRedis.instances).toHaveLength(3);
    expect(doorbellReads(FakeRedis.instances[2])).toHaveLength(1);
    await queue.stop();
    expect(FakeRedis.instances[2]?.calls).toContainEqual(['disconnect']);
  });

  it('reads on the recovery interval when the doorbell missed an entry', async () => {
    vi.useFakeTimers();
    const { queue } = await started({ visibilityMs: 1000 });
    const handled: string[] = [];
    await subscribe(queue, 'jobs', {
      consumerGroup: 'billing',
      handler: async (message) => {
        handled.push(message.id);
      },
    });
    const doorbell = FakeRedis.instances[1];
    if (!doorbell) throw new Error('missing doorbell client');
    add(doorbell, [['hexok:queue:jobs', [['6-1', ['payload', '{}']]]]]);
    await vi.advanceTimersByTimeAsync(499);
    expect(handled).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(handled).toEqual(['6-1']);
    await queue.stop();
  });

  it('promotes every subscribed topic once per tick in one script', async () => {
    vi.useFakeTimers();
    const logs = recordingLogger();
    const { queue, commands } = await started({
      promoteMs: 1000,
      logger: logs.sink,
    });
    for (const [topic, group] of [
      ['jobs', 'billing'],
      ['jobs', 'audit'],
      ['other', 'billing'],
    ] as const) {
      await subscribe(queue, topic, {
        consumerGroup: group,
        handler: async () => 'ack',
      });
    }
    const wrongType =
      'WRONGTYPE Operation against a key holding the wrong kind of value';
    commands.promoteReplies.set('hexok:queue:jobs', wrongType);
    await vi.advanceTimersByTimeAsync(1000);
    const evals = commands.calls.filter((call) => call[0] === 'eval');
    expect(evals).toEqual([
      [
        'eval',
        5,
        'hexok:queue-delayed:jobs',
        'hexok:queue:jobs',
        'hexok:queue-delayed:other',
        'hexok:queue:other',
        'hexok:queue:',
        1000,
        'jobs',
        'other',
      ],
    ]);
    // A bad key fails only its own topic.
    expect(logs.calls).toEqual([
      [
        'error',
        new Error(wrongType),
        { adapter: 'queue', connection: 'commands', topic: 'jobs' },
      ],
    ]);
    await queue.stop();
  });
});

function recordingLogger() {
  const calls: unknown[][] = [];
  const sink = {
    debug: (...args: unknown[]) => calls.push(['debug', ...args]),
    info: (...args: unknown[]) => calls.push(['info', ...args]),
    warn: (...args: unknown[]) => calls.push(['warn', ...args]),
    error: (...args: unknown[]) => calls.push(['error', ...args]),
  };
  return { calls, sink };
}

/** `JSON.stringify(new Error())` is `{}`, so errors expand to their fields, message, and stack. */
function textOf(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item instanceof Error
      ? {
          ...item,
          name: item.name,
          message: item.message,
          stack: item.stack,
          cause: item.cause,
        }
      : item,
  );
}

const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/** Resolves `'settled'` if `promise` settles within 200ms of real time, else `'pending'`. */
function promptly(promise: Promise<unknown>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('pending'), 200);
  });
  return Promise.race([promise.then(() => 'settled'), pending]).finally(() =>
    clearTimeout(timer),
  );
}

function settledFlag(promise: Promise<unknown>): () => boolean {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  return () => settled;
}

function callsOf(
  commands: { calls: unknown[][] } | undefined,
  subcommand: string,
): unknown[][] {
  return (
    commands?.calls.filter(
      (call) => call[0] === 'xgroup' && call[1] === subcommand,
    ) ?? []
  );
}

function scriptStream(
  commands: FakeRedis,
  key: string,
  fields: {
    length: number;
    lastGeneratedId: string;
    groups: number;
    firstId?: string;
  },
): void {
  commands.xinfoReplies.set(['STREAM', key].join('\0'), [
    'length',
    fields.length,
    'last-generated-id',
    fields.lastGeneratedId,
    'groups',
    fields.groups,
    'first-entry',
    fields.firstId ? [fields.firstId, ['payload', '{}']] : null,
  ]);
}

function scriptGroup(
  commands: FakeRedis,
  key: string,
  group: {
    name: string;
    consumers: number;
    pending: number;
    lastDeliveredId: string;
  },
): void {
  const current = commands.xinfoReplies.get(['GROUPS', key].join('\0'));
  const groups = Array.isArray(current) ? current : [];
  groups.push([
    'name',
    group.name,
    'consumers',
    group.consumers,
    'pending',
    group.pending,
    'last-delivered-id',
    group.lastDeliveredId,
  ]);
  commands.xinfoReplies.set(['GROUPS', key].join('\0'), groups);
}

function scriptConsumer(
  commands: FakeRedis,
  key: string,
  group: string,
  consumer: { name: string; pending: number; idle: number },
): void {
  const replyKey = ['CONSUMERS', key, group].join('\0');
  const current = commands.xinfoReplies.get(replyKey);
  const consumers = Array.isArray(current) ? current : [];
  consumers.push([
    'name',
    consumer.name,
    'pending',
    consumer.pending,
    'idle',
    consumer.idle,
  ]);
  commands.xinfoReplies.set(replyKey, consumers);
}
