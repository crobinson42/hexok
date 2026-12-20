import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  LifecycleError,
  type LifecycleState,
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
  sleep,
} from '@hexok/ioredis-lifecycle';
import {
  assertMaxDeliveries,
  deliveryAllowed,
  dispositionOf,
  Queue,
  type QueueDisposition,
  type QueueHandler,
  type QueueMaxDeliveries,
  type QueuePublishOptions,
  type QueueRetryIn,
  type QueueStartFrom,
  type QueueSubscribeOptions,
  retryExhausted,
} from '@hexok/queue';
import { Adapter } from 'hexok';
import type { Redis, RedisOptions } from 'ioredis';
import { decodeJson, encodeJson } from './codec.js';
import {
  maintainStreams,
  type RedisQueueMaintainOptions,
  type RedisQueueMaintainReport,
  type RedisQueueMaintainSkipReason,
  type RedisQueueStuckReason,
} from './maintain.js';
import {
  courtesyPark,
  type ParkedError,
  type ParkSink,
  parkedError,
} from './park.js';
import {
  type CleanTopicReport,
  cleanTopic,
  encodeRetention,
  type KeepUnfinishedFor,
  promoteDue,
} from './retention.js';
import {
  ackDeleted,
  addDelayed,
  delayedMember,
  releaseConsumer,
  retryLater,
} from './scripts.js';

export type {
  KeepUnfinishedFor,
  RedisQueueMaintainOptions,
  RedisQueueMaintainReport,
  RedisQueueMaintainSkipReason,
  RedisQueueStuckReason,
};

export interface RedisQueueConfig {
  readonly redis: RedisConnection;
  /**
   * How long a message waits for every group to finish it: `{ days: 7 }`, `{ hours: 2 }`, or `'forever'`.
   * A message still unfinished after that is removed and the removal is logged. A delayed message counts from its due time.
   * It takes effect when this process publishes. Redis keeps it for the topic, so a process that only subscribes follows its publisher.
   */
  readonly keepUnfinishedFor: KeepUnfinishedFor;
  readonly keyPrefix?: string;
  /** Each topic's delayed entries are the sorted set `<delayedPrefix><topic>`. Default `'hexok:queue-delayed:'`. */
  readonly delayedPrefix?: string;
  /** How often the queue moves due delayed entries of every subscribed topic into their streams, in one script. Default 1000. */
  readonly promoteMs?: number;
  readonly visibilityMs?: number;
  readonly batch?: number;
  /** How long one doorbell `XREAD` blocks before it reads again. A topic subscribed during a read joins the next one. Default 1000. */
  readonly blockMs?: number;
  /**
   * About the most entries a topic this process publishes to may hold. Past it, each publish deletes the oldest entries, finished or not, and the queue logs an error.
   * Unset, only `keepUnfinishedFor` bounds the messages that wait.
   */
  readonly maxLen?: number;
  /**
   * How long `stop()` and `unsubscribe()` wait for handlers, consumer release, and `QUIT`. Default 10000.
   * A handler still running is no longer waited for. It keeps running until the process exits, and its entry is not acked,
   * so another consumer delivers it again after `visibilityMs`. A stop shorter than `visibilityMs` is safe, and 10 seconds fits the default Kubernetes grace period beside other adapters.
   */
  readonly stopTimeoutMs?: number;
  /** Rejects `start()` with `StartTimeout` when Redis is not ready in time. Unset, `start()` waits for Redis. */
  readonly startTimeoutMs?: number;
  readonly encode?: (payload: unknown) => string;
  /**
   * Passing `decode`, even `JSON.parse`, opts into retry semantics for a decode failure: it counts as a handler throw.
   * It follows `onError` and `maxDeliveries`, and at the ceiling it parks `{ reason: 'decode-failed' }` with `quarantine`.
   * The default decode parks and acknowledges at once, because an entry that is not JSON cannot become JSON.
   */
  readonly decode?: (raw: string) => unknown;
  readonly logger?: LogSink;
  readonly quarantine?: ParkSink;
}

/** Why `stop()` or `unsubscribe()` left a consumer in its group. */
export type RedisQueueKeptReason =
  | 'inflight'
  | 'not_ready'
  | 'pending'
  | 'timeout';

/** A consumer that `stop()` or `unsubscribe()` left for `XAUTOCLAIM` or `maintain()`. */
export interface RedisQueueKeptConsumer {
  readonly topic: string;
  readonly group: string;
  readonly consumer: string;
  readonly reason: RedisQueueKeptReason;
}

type Clients = { readonly commands: Redis };

/** Runs one command on the commands client through the lifecycle. */
type CommandRun = <T>(command: (clients: Clients) => Promise<T>) => Promise<T>;

interface Subscription {
  readonly topic: string;
  readonly group: string;
  readonly key: string;
  readonly consumer: string;
  readonly delayedKey: string;
  readonly startId: string;
  readonly maxDeliveries: QueueMaxDeliveries;
  readonly onError: QueueDisposition;
  readonly handler: QueueHandler<unknown>;
  /** Aborts on `unsubscribe` or `stop()`. It ends the current read or backoff. */
  readonly abort: AbortController;
  /**
   * How a settled handler runs `XACK`. `unsubscribe` and `stop()` swap in their own run while they wait for handlers,
   * and clear it when they stop waiting, so a handler that returns later does not `XACK`.
   */
  ack: CommandRun | undefined;
  readonly inflight: Set<string>;
  /** Handler slots not in use. The read loop and `XAUTOCLAIM` share them. */
  free: number;
  /** Woken when a slot frees or the subscription closes. Each one checks again. */
  readonly waiters: Array<() => void>;
  /** Handler calls in progress, each holding one slot. */
  readonly running: Set<Promise<void>>;
  heartbeat: ReturnType<typeof setInterval> | undefined;
  recovery: ReturnType<typeof setInterval> | undefined;
  /** Where the next `XAUTOCLAIM` resumes. */
  claimCursor: string;
  /** `XAUTOCLAIM` runs. */
  readonly recovering: Set<Promise<void>>;
  /** The stream may hold entries this subscription has not read. A read clears it, and a full read or a wake sets it again. */
  wanted: boolean;
  /** The reads in progress, if any. Handlers they started can still be in `running`. */
  pumping: Promise<void> | undefined;
}

/** A subscribed topic. The doorbell watches its stream, and the promote script moves its delayed entries. */
interface Topic {
  readonly name: string;
  readonly key: string;
  readonly delayedKey: string;
  /** The newest entry id the doorbell has seen. An entry after it wakes the topic's subscriptions. */
  lastId: string;
  readonly subs: Set<Subscription>;
  /** When promote runs started finding the stream at its back-pressure mark, and when that was last logged. */
  heldSince: number | undefined;
  heldLoggedAt: number | undefined;
}

/** What every subscription shares: one blocking doorbell connection and one promote timer. It exists while any subscription does. */
interface Reader {
  readonly client: Redis;
  /** Ends the doorbell loop and its read. */
  readonly abort: AbortController;
  readonly promote: ReturnType<typeof setInterval>;
  promoting: boolean;
}

/** One handler call. `active` turns false when the handler returns. `run` is its entry's dispatch, in `running`. */
interface HandlerCall {
  readonly sub: Subscription;
  active: boolean;
  run: Promise<void> | undefined;
}

type StreamEntry = [string, string[]];
type StreamRead = [string, StreamEntry[]];

const ADAPTER = 'queue';

/** How many entries `keptConsumers` holds. The `warn` log records every kept consumer. */
const MAX_KEPT_CONSUMERS = 1000;

/** How many delayed entries one promote run moves at most. */
const PROMOTE_MAX = 1000;

/** How often each process cleans the topics it publishes or subscribes to. */
const CLEAN_MS = 60_000;

/** A publisher also cleans a topic after this many publishes, so a busy topic does not wait a minute. */
const CLEAN_EVERY = 1000;

/** How many waiting messages are worth a warning, and how often the queue repeats it. */
const WAITING_WARN = 10_000;
const WAITING_LOG_MS = 3_600_000;

/** How long promote runs find the stream at its mark before the queue logs it, and how often it logs that or a full stream again. */
const HELD_LOG_MS = 60_000;

/**
 * How long past `blockMs` the doorbell waits for Redis before it reconnects.
 * It outlasts a short stall, such as a failover or a busy event loop, and ends a dead socket before TCP keepalive would.
 */
const DOORBELL_GRACE_MS = 10_000;

/** The default logger. A failure is never silent. Pass a logger to send it elsewhere. */
const consoleSink: LogSink = {
  debug() {},
  info() {},
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
};

function startIdOf(startFrom: QueueStartFrom | undefined): string {
  if (startFrom === undefined || startFrom === 'earliest') return '0';
  if (startFrom === 'now') return '$';
  if ('afterTimestampMs' in startFrom) return `${startFrom.afterTimestampMs}-0`;
  return startFrom.afterStreamId;
}

function isNoGroup(error: unknown): boolean {
  return error instanceof Error && error.message.includes('NOGROUP');
}

function isBusyGroup(error: unknown): boolean {
  return error instanceof Error && error.message.includes('BUSYGROUP');
}

/** Keeps `name` and a string `code`. Drops `command`, `cause`, and any other field that can carry the payload. */
function scrubbed(error: unknown, message: string): Error {
  const clean = new Error(message);
  if (!(error instanceof Error)) return clean;
  clean.name = error.name;
  const code: unknown = (error as { code?: unknown }).code;
  if (typeof code === 'string') return Object.assign(clean, { code });
  return clean;
}

function isStreamEntry(entry: unknown): entry is StreamEntry {
  return (
    Array.isArray(entry) &&
    typeof entry[0] === 'string' &&
    Array.isArray(entry[1])
  );
}

function deliveryCountOf(reply: unknown, id: string): number | undefined {
  if (!Array.isArray(reply)) return undefined;
  for (const row of reply) {
    if (!Array.isArray(row) || row[0] !== id) continue;
    return pendingCount(row[3]);
  }
  return undefined;
}

/** A pending-list counter. `0` and unsafe numbers are not a delivery count. */
function pendingCount(value: unknown): number | undefined {
  const count =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(count) || count < 1) return undefined;
  return count;
}

function exhaustedError(thrown: unknown): ParkedError {
  if (thrown === undefined) {
    return { name: 'Error', message: 'queue: deliveries exhausted' };
  }
  return { ...parkedError(thrown), message: 'queue: deliveries exhausted' };
}

function fieldOf(fields: string[], name: string): string | undefined {
  for (let i = 0; i < fields.length - 1; i += 2) {
    if (fields[i] === name) return fields[i + 1];
  }
  return undefined;
}

/** The entry's `retries` field. A missing, negative, fractional, or unsafe value reads as 0. */
function retriesOf(fields: string[]): number {
  const text = fieldOf(fields, 'retries');
  if (text === undefined || !/^\d+$/.test(text)) return 0;
  const count = Number(text);
  return Number.isSafeInteger(count) ? count : 0;
}

/**
 * The doorbell's own deadline, in place of the caller's timeouts, which do not allow for `BLOCK`.
 * `socketTimeout` is the one that recovers: it closes a socket that stopped answering, and ioredis reconnects and sends the read again.
 * `commandTimeout` and `blockingTimeout` only settle the read. The next read then waits on the same dead socket.
 * `BLOCK 0` has no end to wait past, so it gets no deadline.
 */
function doorbellTimeouts(blockMs: number): RedisOptions {
  return {
    commandTimeout: undefined,
    blockingTimeout: undefined,
    socketTimeout: blockMs > 0 ? blockMs + DOORBELL_GRACE_MS : undefined,
  };
}

/** The id of the stream's newest entry, or `0-0` when it has none. */
async function tailOf(client: Redis, key: string): Promise<string> {
  const rows = await client.xrevrange(key, '+', '-', 'COUNT', 1);
  return rows[0]?.[0] ?? '0-0';
}

async function createGroup(
  commands: Redis,
  key: string,
  group: string,
  startId: string,
): Promise<void> {
  try {
    await commands.xgroup('CREATE', key, group, startId, 'MKSTREAM');
  } catch (error) {
    if (!isBusyGroup(error)) throw error;
  }
}

/**
 * The subscription's reads, its `XAUTOCLAIM` runs, then every handler they started.
 * `caller` is a handler of `sub` that called `stop()` or `unsubscribe()`. Its own run is left out, so it does not wait for itself.
 */
async function handlersOf(
  sub: Subscription,
  caller?: HandlerCall,
): Promise<void> {
  await Promise.all([sub.pumping, ...sub.recovering]);
  await Promise.all([...sub.running].filter((run) => run !== caller?.run));
}

/** Throws unless `value` is a finite number of milliseconds, zero or more. */
function assertDelay(name: 'delayMs' | 'retryInMs', value: number): void {
  if (Number.isFinite(value) && value >= 0) return;
  throw new Error(`queue: ${name} must be a finite number, zero or more`);
}

/** Resolves when `promise` settles or `signal` aborts, whichever is first. It removes its listener either way. */
function settledOrAborted(
  promise: Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
    promise.then(done, done);
  });
}

export class RedisQueue extends Adapter(Queue) {
  readonly #redis: RedisConnection;
  readonly #keyPrefix: string;
  readonly #delayedPrefix: string;
  readonly #promoteMs: number;
  readonly #visibilityMs: number;
  readonly #stopTimeoutMs: number;
  readonly #batch: number;
  readonly #blockMs: number;
  readonly #maxLen: number | undefined;
  /** This process's choice, as Redis stores it. */
  readonly #retention: string;
  readonly #encode: (payload: unknown) => string;
  readonly #decode: (raw: string) => unknown;
  /** `decode` was passed. A decode failure then counts as a handler throw. */
  readonly #customDecode: boolean;
  readonly #logger: LogSink;
  readonly #quarantine: ParkSink | undefined;
  readonly #lifecycle: RedisLifecycle<Clients>;
  #cleanTimer: ReturnType<typeof setInterval> | undefined;
  /** A slow run would otherwise overlap the next. */
  #cleaning = false;
  /** When `start()` finished, on this process's monotonic clock. */
  #startedAt = 0;
  /** Topics this process published to since `start()`, and how many publishes since it last cleaned each. */
  readonly #published = new Map<string, number>();
  /** When each warning about a topic was last logged. */
  readonly #loggedAt = new Map<string, number>();
  #kept: RedisQueueKeptConsumer[] = [];
  readonly #subs = new Map<string, Subscription>();
  /** Subscribed topics by stream key. */
  readonly #topics = new Map<string, Topic>();
  #reader: Reader | undefined;
  /**
   * The handler call running now. A handler that calls `unsubscribe` on its own subscription, or `stop()`, would otherwise wait for itself until `stopTimeoutMs`.
   * The mark is per call and ends when the handler returns. Work it leaves behind, such as a timer, inherits the context, and must not count as the handler.
   */
  readonly #handling = new AsyncLocalStorage<HandlerCall>();

  constructor(config: RedisQueueConfig) {
    super();
    for (const name of ['retentionMs', 'trim'] as const) {
      if (Reflect.get(config, name) === undefined) continue;
      throw new Error(
        `queue: ${name} was removed in 4.0. keepUnfinishedFor says how long a message waits, and finished messages are removed for you.`,
      );
    }
    this.#retention = encodeRetention(config.keepUnfinishedFor, config.maxLen);
    this.#redis = config.redis;
    this.#keyPrefix = config.keyPrefix ?? 'hexok:queue:';
    this.#delayedPrefix = config.delayedPrefix ?? 'hexok:queue-delayed:';
    this.#promoteMs = config.promoteMs ?? 1000;
    this.#visibilityMs = config.visibilityMs ?? 30_000;
    this.#stopTimeoutMs = config.stopTimeoutMs ?? 10_000;
    this.#batch = config.batch ?? 10;
    this.#blockMs = config.blockMs ?? 1000;
    this.#maxLen = config.maxLen;
    this.#encode = config.encode ?? encodeJson;
    this.#decode = config.decode ?? decodeJson;
    this.#customDecode = config.decode !== undefined;
    this.#logger = config.logger ?? consoleSink;
    this.#quarantine = config.quarantine;
    this.#lifecycle = new RedisLifecycle({
      adapter: ADAPTER,
      stopTimeoutMs: this.#stopTimeoutMs,
      startTimeoutMs: config.startTimeoutMs,
      logger: this.#logger,
    });
  }

  /** `ready` from `start()` until `stop()`, even while Redis is down. Gate traffic on it, not Redis health. */
  get state(): LifecycleState {
    return this.#lifecycle.state;
  }

  /** The newest 1,000 consumers `stop()` and `unsubscribe()` kept since the last `start()`. A later `maintain()` or `XAUTOCLAIM` does not change this list. */
  get keptConsumers(): readonly RedisQueueKeptConsumer[] {
    return this.#kept;
  }

  override start(): Promise<void> {
    return this.#lifecycle.start(
      () => ({ commands: openRedis(this.#redis) }),
      () => {
        this.#kept = [];
        this.#startedAt = performance.now();
        this.#published.clear();
        this.#loggedAt.clear();
        this.#cleanTimer = setInterval(() => {
          void this.#cleanAll();
        }, CLEAN_MS);
      },
    );
  }

  async publish(
    topic: string,
    payload: unknown,
    options: QueuePublishOptions = {},
  ): Promise<string> {
    // A state error comes before encoding, so it is never parked.
    this.#lifecycle.assertReady('publish');
    const delayMs = options.delayMs ?? 0;
    assertDelay('delayMs', delayMs);
    const sensitive = options.sensitive === true;
    let encoded: string;
    try {
      encoded = this.#encode(payload);
    } catch (error) {
      await this.#parkPublish(topic, payload, error, {
        sensitive,
        generic: 'queue: encode failed',
      });
      throw sensitive ? scrubbed(error, 'queue: encode failed') : error;
    }
    const id =
      delayMs > 0
        ? await this.#publishLater(topic, payload, encoded, sensitive, delayMs)
        : await this.#publishNow(topic, payload, encoded, sensitive);
    // The first publish saves this process's choice for the topic. The count restarts first, so one of many concurrent publishes cleans.
    const published = this.#published.get(topic);
    const due = published === undefined || published + 1 >= CLEAN_EVERY;
    this.#published.set(topic, due ? 0 : published + 1);
    if (due) await this.#clean(topic);
    return id;
  }

  /** `XADD`s the entry and resolves its stream id. */
  async #publishNow(
    topic: string,
    payload: unknown,
    encoded: string,
    sensitive: boolean,
  ): Promise<string> {
    const key = this.#key(topic);
    const fields = ['payload', encoded];
    if (sensitive) fields.push('sensitive', '1');
    let id: string;
    try {
      const written = await this.#lifecycle.run('publish', ({ commands }) =>
        this.#maxLen === undefined
          ? commands.xadd(key, '*', ...fields)
          : commands.xadd(key, 'MAXLEN', '~', this.#maxLen, '*', ...fields),
      );
      if (typeof written !== 'string') {
        throw new Error('queue: XADD did not return an id');
      }
      id = written;
    } catch (error) {
      await this.#parkPublish(topic, payload, error, {
        sensitive,
        generic: 'queue: XADD failed',
      });
      if (!(error instanceof Error)) throw new Error('queue: XADD failed');
      // ioredis puts the XADD args, payload included, on `error.command`. A lifecycle error holds no payload and keeps its class.
      throw sensitive && !LifecycleError.is(error)
        ? scrubbed(error, error.message)
        : error;
    }
    return id;
  }

  /**
   * Adds the entry to the topic's delayed set, due `delayMs` from now on the Redis clock, and resolves the member's id.
   * A subscription's promote run moves it into the stream once it is due.
   */
  async #publishLater(
    topic: string,
    payload: unknown,
    encoded: string,
    sensitive: boolean,
    delayMs: number,
  ): Promise<string> {
    const { id, member } = delayedMember(encoded, sensitive);
    try {
      await this.#lifecycle.run('publish', ({ commands }) =>
        addDelayed(commands, this.#delayedKey(topic), {
          delayMs: Math.ceil(delayMs),
          member,
        }),
      );
    } catch (error) {
      await this.#parkPublish(topic, payload, error, {
        sensitive,
        generic: 'queue: ZADD failed',
      });
      if (!(error instanceof Error)) throw new Error('queue: ZADD failed');
      // ioredis puts the member, payload included, on `error.command`, whether or not the entry is sensitive.
      throw LifecycleError.is(error) ? error : scrubbed(error, error.message);
    }
    return id;
  }

  async subscribe<T>(
    topic: string,
    options: QueueSubscribeOptions<T>,
  ): Promise<void> {
    const group = options.consumerGroup;
    const mapKey = `${topic}\0${group}`;
    const already = new Error(
      `queue: already subscribed to ${topic} group ${group}`,
    );
    if (this.#subs.has(mapKey)) throw already;
    assertMaxDeliveries(options.maxDeliveries);
    const concurrency = options.concurrency ?? 1;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error('queue: concurrency must be a positive integer');
    }
    const key = this.#key(topic);
    const startId = startIdOf(options.startFrom);
    await this.#lifecycle.run('subscribe', ({ commands }) =>
      createGroup(commands, key, group, startId),
    );
    // The doorbell wakes on entries after this tail. The first read below takes those before it.
    const tail = this.#topics.has(key)
      ? undefined
      : await this.#lifecycle.run('subscribe', ({ commands }) =>
          tailOf(commands, key),
        );
    if (this.#subs.has(mapKey)) throw already;
    // Throws `Stopped` when stop() began during the group create, so no connection opens.
    this.#lifecycle.assertReady('subscribe');
    const sub: Subscription = {
      topic,
      group,
      key,
      delayedKey: this.#delayedKey(topic),
      consumer: `hexok:${process.pid}:${randomUUID()}`,
      startId,
      maxDeliveries: options.maxDeliveries,
      onError: options.onError ?? 'retry',
      handler: options.handler as QueueHandler<unknown>,
      abort: new AbortController(),
      ack: (command) => this.#lifecycle.run('subscribe', command),
      inflight: new Set(),
      free: concurrency,
      waiters: [],
      running: new Set(),
      heartbeat: undefined,
      recovery: undefined,
      claimCursor: '0-0',
      recovering: new Set(),
      wanted: false,
      pumping: undefined,
    };
    this.#subs.set(mapKey, sub);
    this.#topicOf(sub, tail ?? '0-0').subs.add(sub);
    this.#reader ??= this.#openReader();
    const heartbeatMs = Math.max(1, Math.floor(this.#visibilityMs / 3));
    const recoveryMs = Math.max(1, Math.floor(this.#visibilityMs / 2));
    sub.heartbeat = setInterval(() => {
      void this.#heartbeat(sub);
    }, heartbeatMs);
    sub.recovery = setInterval(() => {
      // A wake the doorbell missed, such as on a stream deleted and created again, is read here.
      this.#wake(sub);
      // A slow run would otherwise overlap the next and claim the same entries twice.
      if (sub.recovering.size > 0) return;
      const run = this.#recover(sub).finally(() => {
        sub.recovering.delete(run);
      });
      sub.recovering.add(run);
    }, recoveryMs);
    this.#wake(sub);
  }

  /**
   * Ends one subscription the way `stop()` ends them all, within `stopTimeoutMs`.
   * It waits for the subscription's handlers, then removes its consumer when nothing was in flight.
   */
  async unsubscribe(
    topic: string,
    options: { readonly consumerGroup: string },
  ): Promise<void> {
    const mapKey = `${topic}\0${options.consumerGroup}`;
    const sub = this.#subs.get(mapKey);
    if (!sub) return;
    this.#closeSub(sub);
    // Redis can stop answering mid-call, and ioredis would hold the release until it returns.
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort(
        new Error(
          `queue: unsubscribe() stopped waiting for Redis after ${this.#stopTimeoutMs}ms. maintain() removes a consumer left behind.`,
        ),
      );
    }, this.#stopTimeoutMs);
    const run: CommandRun = (command) =>
      this.#lifecycle.run('unsubscribe', command, { signal: deadline.signal });
    sub.ack = run;
    try {
      await settledOrAborted(
        handlersOf(sub, this.#callerOf(sub)),
        deadline.signal,
      );
      sub.ack = undefined;
      if (deadline.signal.aborted) {
        this.#keep(
          sub,
          'timeout',
          `queue: unsubscribe() stopped waiting for handlers after ${this.#stopTimeoutMs}ms. The consumer is left for maintain().`,
        );
      } else {
        await this.#releaseConsumer(sub, run, 'unsubscribe()');
      }
    } finally {
      sub.ack = undefined;
      clearTimeout(timer);
    }
    // stop() and a new subscribe() can run while this waits. Only this subscription's entry is removed.
    if (this.#subs.get(mapKey) === sub) this.#subs.delete(mapKey);
  }

  async maintain(
    options: RedisQueueMaintainOptions = {},
  ): Promise<RedisQueueMaintainReport> {
    this.#lifecycle.assertReady('maintain');
    return maintainStreams({
      run: (command) =>
        this.#lifecycle.run('maintain', ({ commands }) => command(commands)),
      keyPrefix: this.#keyPrefix,
      delayedPrefix: this.#delayedPrefix,
      options,
      logger: this.#logger,
    });
  }

  override stop(): Promise<void> {
    return this.#lifecycle.stop(async ({ run, signal }) => {
      clearInterval(this.#cleanTimer);
      this.#cleanTimer = undefined;
      const subs = [...this.#subs.values()];
      this.#subs.clear();
      const stopRun: CommandRun = (command) => run('stop', command);
      for (const sub of subs) {
        this.#closeSub(sub);
        // A handler that finishes during a deploy is acked, so its entry is not delivered again.
        sub.ack = stopRun;
      }
      // Handlers finish before consumers are released. `signal` aborts when stop() stops waiting.
      await settledOrAborted(
        Promise.all(subs.map((sub) => handlersOf(sub, this.#callerOf(sub)))),
        signal,
      );
      for (const sub of subs) sub.ack = undefined;
      if (signal.aborted) {
        for (const sub of subs) {
          this.#keep(
            sub,
            'timeout',
            `queue: stop() stopped waiting for handlers after ${this.#stopTimeoutMs}ms. The consumer is left for maintain().`,
          );
        }
        return;
      }
      await Promise.all(
        subs.map((sub) => this.#releaseConsumer(sub, stopRun, 'stop()')),
      );
    });
  }

  /**
   * Removes this subscription's consumer with one script that keeps it when it owns a pending entry.
   * A consumer kept that way is left for `XAUTOCLAIM` or `maintain()`, and logged with its reason.
   */
  async #releaseConsumer(
    sub: Subscription,
    run: CommandRun,
    caller: 'stop()' | 'unsubscribe()',
  ): Promise<void> {
    if (sub.inflight.size > 0) {
      this.#keep(
        sub,
        'inflight',
        `queue: ${caller} kept the consumer because a delivery is still in flight. It is left for XAUTOCLAIM or maintain().`,
      );
      return;
    }
    try {
      const released = await run(async ({ commands }) => {
        // A client that is not ready holds the script in its offline queue until stop() gives up.
        if (commands.status !== 'ready') return 'not_ready';
        return releaseConsumer(commands, sub.key, sub.group, sub.consumer);
      });
      if (released === 'not_ready') {
        this.#keep(
          sub,
          'not_ready',
          `queue: ${caller} kept the consumer because the commands connection is not ready. It is left for maintain().`,
        );
      } else if (released === 'kept') {
        this.#keep(
          sub,
          'pending',
          `queue: ${caller} kept the consumer because it owns a pending entry. It is left for XAUTOCLAIM or maintain().`,
        );
      }
    } catch (error) {
      this.#logFailure(error, 'consumer release', this.#fields(sub));
    }
  }

  #keep(
    sub: Subscription,
    reason: RedisQueueKeptReason,
    message: string,
  ): void {
    const { topic, group, consumer } = sub;
    this.#kept.push({ topic, group, consumer, reason });
    if (this.#kept.length > MAX_KEPT_CONSUMERS) this.#kept.shift();
    this.#logger.warn(message, {
      ...this.#fields(sub),
      consumer,
      reason,
    });
  }

  /** Aborts the read, clears the timers, and wakes slot waiters. The last subscription to close also closes the reader. */
  #closeSub(sub: Subscription): void {
    sub.abort.abort(new Error('queue: the subscription was closed'));
    if (sub.heartbeat) clearInterval(sub.heartbeat);
    if (sub.recovery) clearInterval(sub.recovery);
    sub.heartbeat = undefined;
    sub.recovery = undefined;
    for (const wake of sub.waiters.splice(0)) wake();
    const topic = this.#topics.get(sub.key);
    if (topic?.subs.delete(sub) && topic.subs.size === 0) {
      this.#topics.delete(sub.key);
    }
    if (this.#topics.size === 0) this.#closeReader();
  }

  /** The subscription's topic. A topic subscribed for the first time starts from `tail`. */
  #topicOf(sub: Subscription, tail: string): Topic {
    const known = this.#topics.get(sub.key);
    if (known) return known;
    const topic: Topic = {
      name: sub.topic,
      key: sub.key,
      delayedKey: sub.delayedKey,
      lastId: tail,
      subs: new Set(),
      heldSince: undefined,
      heldLoggedAt: undefined,
    };
    this.#topics.set(sub.key, topic);
    return topic;
  }

  /**
   * Opens the doorbell connection and starts the promote timer. Call it only while ready, after the first topic is added.
   */
  #openReader(): Reader {
    const client = this.#lifecycle.attach({
      operation: 'subscribe',
      connection: 'blocking',
      open: () => openRedis(this.#redis, doorbellTimeouts(this.#blockMs)),
    });
    const reader: Reader = {
      client,
      abort: new AbortController(),
      promote: setInterval(() => {
        if (reader.promoting) return;
        reader.promoting = true;
        void this.#promote().finally(() => {
          reader.promoting = false;
        });
      }, this.#promoteMs),
      promoting: false,
    };
    void this.#ring(reader);
    return reader;
  }

  /** Ends the doorbell read and disconnects its client. A `QUIT` after that could wait in the offline queue. */
  #closeReader(): void {
    const reader = this.#reader;
    if (!reader) return;
    this.#reader = undefined;
    clearInterval(reader.promote);
    reader.abort.abort(new Error('queue: the reader was closed'));
    this.#lifecycle.detach(reader.client);
  }

  /** Resolves the number of free slots once there is at least one, or 0 when the subscription closes first. */
  async #freeSlots(sub: Subscription): Promise<number> {
    while (sub.free === 0 && !sub.abort.signal.aborted) {
      await new Promise<void>((resolve) => sub.waiters.push(resolve));
    }
    return sub.abort.signal.aborted ? 0 : sub.free;
  }

  /** Takes one slot, waiting for one to free. Resolves false when the subscription closes first. */
  async #takeSlot(sub: Subscription): Promise<boolean> {
    while ((await this.#freeSlots(sub)) > 0) {
      // Another taker can run between the wait and this line, so check again before taking.
      if (sub.free > 0) {
        sub.free -= 1;
        return true;
      }
    }
    return false;
  }

  #releaseSlot(sub: Subscription): void {
    sub.free += 1;
    for (const wake of sub.waiters.splice(0)) wake();
    // A read cut short by full slots, or a wake while they were full, reads now.
    if (sub.wanted) this.#wake(sub);
  }

  /** Asks the subscription to read. A read in progress reads again when it ends, and one with no free slot waits for one. */
  #wake(sub: Subscription): void {
    if (sub.abort.signal.aborted) return;
    sub.wanted = true;
    if (sub.pumping !== undefined || sub.free === 0) return;
    sub.pumping = this.#pump(sub).finally(() => {
      sub.pumping = undefined;
      // A wake that came after the last read began, and found it running.
      if (sub.wanted) this.#wake(sub);
    });
  }

  /**
   * Reads with non-blocking `XREADGROUP` on the commands connection while the subscription is wanted and has a free slot.
   * A full read leaves it wanted, so it reads again, now or when a slot frees.
   */
  async #pump(sub: Subscription): Promise<void> {
    const { signal } = sub.abort;
    let failures = 0;
    while (sub.wanted && sub.free > 0 && !signal.aborted) {
      sub.wanted = false;
      // A read asks only for free slots, so XAUTOCLAIM can still claim into the rest.
      const count = Math.min(this.#batch, sub.free);
      let rows: StreamRead[] | null;
      try {
        // The signal ends a read on a reconnecting client, which waits in the offline queue.
        rows = await this.#lifecycle.run(
          'subscribe',
          ({ commands }) =>
            commands.xreadgroup(
              'GROUP',
              sub.group,
              sub.consumer,
              'COUNT',
              count,
              'STREAMS',
              sub.key,
              '>',
            ) as Promise<StreamRead[] | null>,
          { signal },
        );
        failures = 0;
      } catch (error) {
        if (signal.aborted || LifecycleError.is(error)) return;
        sub.wanted = true;
        if (isNoGroup(error)) {
          if (await this.#restoreGroup(sub)) continue;
        } else {
          this.#logFailure(error, 'XREADGROUP', this.#fields(sub));
        }
        failures += 1;
        await sleep(backoffMs(failures), signal);
        continue;
      }
      let read = 0;
      for (const [, entries] of rows ?? []) {
        read += entries.length;
        await this.#handleBatch(sub, entries);
      }
      if (read >= count) sub.wanted = true;
    }
  }

  /**
   * The doorbell. One `XREAD BLOCK` watches every subscribed stream from the last id it saw.
   * When a stream gains entries, it moves that topic's last id to the stream's tail, then wakes the topic's subscriptions.
   * Moving to the tail first means a burst rings once, and an entry added after the tail rings again.
   */
  async #ring(reader: Reader): Promise<void> {
    const { signal } = reader.abort;
    let failures = 0;
    while (!signal.aborted) {
      const topics = [...this.#topics.values()];
      if (topics.length === 0) return;
      let rows: StreamRead[] | null;
      try {
        // The signal ends a read that can remain pending during a reconnecting outage.
        rows = await this.#lifecycle.run(
          'subscribe',
          () =>
            reader.client.xread(
              'COUNT',
              1,
              'BLOCK',
              this.#blockMs,
              'STREAMS',
              ...topics.map((topic) => topic.key),
              ...topics.map((topic) => topic.lastId),
            ) as Promise<StreamRead[] | null>,
          { signal },
        );
        failures = 0;
      } catch (error) {
        if (signal.aborted || LifecycleError.is(error)) return;
        failures += 1;
        this.#logFailure(error, 'XREAD', {
          adapter: ADAPTER,
          connection: 'blocking',
        });
        await sleep(backoffMs(failures), signal);
        continue;
      }
      for (const [key, entries] of rows ?? []) {
        const seen = entries.at(-1)?.[0];
        const tail = await this.#tailFor(reader, key);
        const topic = this.#topics.get(key);
        if (topic === undefined) continue;
        topic.lastId = tail ?? seen ?? topic.lastId;
        for (const sub of topic.subs) this.#wake(sub);
      }
    }
  }

  /** The stream's tail, read on the doorbell connection, or undefined when that fails. */
  async #tailFor(reader: Reader, key: string): Promise<string | undefined> {
    try {
      return await this.#lifecycle.run(
        'subscribe',
        () => tailOf(reader.client, key),
        { signal: reader.abort.signal },
      );
    } catch (error) {
      if (!reader.abort.signal.aborted) {
        this.#logFailure(error, 'XREVRANGE', {
          adapter: ADAPTER,
          connection: 'blocking',
        });
      }
      return undefined;
    }
  }

  /** A sensitive publish parks `{ sensitive: true }` and a `generic` error that keeps only `name` and `code`. */
  async #parkPublish(
    topic: string,
    payload: unknown,
    error: unknown,
    options: { sensitive: boolean; generic: string },
  ): Promise<void> {
    await courtesyPark(
      this.#quarantine,
      {
        source: 'queue',
        operation: 'publish',
        subject: topic,
        payload: options.sensitive ? { sensitive: true } : payload,
        error: parkedError(
          options.sensitive ? scrubbed(error, options.generic) : error,
        ),
        occurredAt: new Date(),
        // Redis may have stored it, so a replay from quarantine can duplicate it.
        context:
          LifecycleError.is(error) && error.code === 'StoppedBeforeReply'
            ? { adapter: 'redis', outcome: 'unknown' }
            : { adapter: 'redis' },
      },
      this.#logger,
    );
  }

  async #parkDeliver(
    sub: Subscription,
    id: string,
    record: {
      payload: unknown;
      error: ParkedError;
      attempts?: number;
    },
  ): Promise<void> {
    await courtesyPark(
      this.#quarantine,
      {
        source: 'queue',
        operation: 'deliver',
        subject: `${sub.topic}:${id}`,
        payload: record.payload,
        error: record.error,
        occurredAt: new Date(),
        context: { adapter: 'redis' },
        ...(record.attempts === undefined ? {} : { attempts: record.attempts }),
      },
      this.#logger,
    );
  }

  /**
   * Every entry of a batch joins the heartbeat when the batch arrives, not when its turn comes.
   * Otherwise an entry waiting for a slot goes idle, and `XAUTOCLAIM`, even this subscription's own, delivers it again.
   * Each entry starts its handler once it takes a slot. This resolves when the last one has started, not finished.
   */
  async #handleBatch(sub: Subscription, entries: StreamEntry[]): Promise<void> {
    for (const [id] of entries) sub.inflight.add(id);
    const counts = sub.abort.signal.aborted
      ? new Map<string, number>()
      : await this.#deliveryCounts(
          sub,
          entries.map(([id]) => id),
        );
    for (const [id, fields] of entries) {
      if (!(await this.#takeSlot(sub))) {
        sub.inflight.delete(id);
        continue;
      }
      const call: HandlerCall = { sub, active: false, run: undefined };
      const run = this.#dispatch(call, id, fields, counts.get(id)).finally(
        () => {
          sub.running.delete(run);
          this.#releaseSlot(sub);
        },
      );
      call.run = run;
      sub.running.add(run);
    }
  }

  /** One `XPENDING` per id. A missing or unusable count is left out of the map. */
  async #deliveryCounts(
    sub: Subscription,
    ids: readonly string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    let replies: Array<[Error | null, unknown]> | null;
    try {
      replies = await this.#lifecycle.run('subscribe', ({ commands }) => {
        const pipe = commands.pipeline();
        for (const id of ids) pipe.xpending(sub.key, sub.group, id, id, 1);
        return pipe.exec();
      });
    } catch (error) {
      this.#logFailure(error, 'XPENDING', this.#fields(sub));
      return counts;
    }
    if (!Array.isArray(replies)) return counts;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (id === undefined) continue;
      const item = replies[i];
      if (!Array.isArray(item)) continue;
      const [failed, reply] = item;
      if (failed) continue;
      const count = deliveryCountOf(reply, id);
      if (count !== undefined) counts.set(id, count);
    }
    return counts;
  }

  async #dispatch(
    call: HandlerCall,
    id: string,
    fields: string[],
    deliveries: number | undefined,
  ): Promise<void> {
    const { sub } = call;
    // A retry replacement belongs to the group that returned it. Every other group acks it unhandled.
    const owner = fieldOf(fields, 'group');
    if (owner !== undefined && owner !== sub.group) {
      await this.#settle(sub, id, 'ack');
      return;
    }
    const raw = fieldOf(fields, 'payload');
    if (raw === undefined) {
      await this.#parkDeliver(sub, id, {
        payload: { reason: 'missing-payload' },
        error: { name: 'Error', message: 'queue: missing payload' },
      });
      await this.#settle(sub, id, 'drop');
      return;
    }
    const decoded = this.#tryDecode(raw);
    if (!decoded.ok && !this.#customDecode) {
      // The default decode cannot succeed on a later delivery. It parks and acknowledges at once.
      this.#logDecodeFailure(sub, id, this.#decodeError(fields, decoded.error));
      await this.#parkDeliver(sub, id, {
        payload: this.#decodeParked(fields, raw),
        error: parkedError(this.#decodeError(fields, decoded.error)),
      });
      await this.#settle(sub, id, 'drop');
      return;
    }
    if (deliveries === undefined) {
      this.#logger.error(new Error('queue: delivery count missing'), {
        adapter: ADAPTER,
        topic: sub.topic,
        group: sub.group,
        id,
      });
      sub.inflight.delete(id);
      return;
    }
    if (!deliveryAllowed(deliveries, sub.maxDeliveries)) {
      if (decoded.ok) {
        await this.#giveUp(sub, id, deliveries, fields, {
          reason: 'deliveries-exhausted',
          payload: decoded.value,
        });
      } else {
        await this.#giveUp(
          sub,
          id,
          deliveries,
          fields,
          { reason: 'decode-failed', raw },
          this.#decodeError(fields, decoded.error),
        );
      }
      return;
    }
    if (!decoded.ok) {
      await this.#decodeFailed(sub, id, deliveries, fields, raw, decoded.error);
      return;
    }
    const payload = decoded.value;
    let thrown = false;
    let thrownError: unknown;
    let returned: QueueDisposition | QueueRetryIn<unknown> | void;
    try {
      call.active = true;
      try {
        returned = await this.#handling.run(call, () =>
          sub.handler({
            id,
            topic: sub.topic,
            payload,
            deliveries,
            retries: retriesOf(fields),
          }),
        );
      } finally {
        call.active = false;
      }
      if (typeof returned === 'object' && returned !== null) {
        // A bad retryInMs or a replacement that fails to encode throws here, and counts as a handler throw.
        const replacement = this.#replacement(sub, returned, raw, fields);
        await this.#retryLater(sub, id, replacement);
        return;
      }
    } catch (error) {
      thrown = true;
      thrownError = error;
      returned = undefined;
      this.#logger.error(
        error instanceof Error ? error : new Error('queue: handler failed'),
        { adapter: ADAPTER, topic: sub.topic, group: sub.group, id },
      );
    }
    const disposition = dispositionOf(returned, thrown, sub.onError);
    if (
      disposition === 'retry' &&
      retryExhausted(deliveries, sub.maxDeliveries)
    ) {
      await this.#giveUp(
        sub,
        id,
        deliveries,
        fields,
        { reason: 'deliveries-exhausted', payload },
        thrownError,
      );
      return;
    }
    await this.#settle(sub, id, disposition);
  }

  /**
   * The delayed-set member that replaces an entry. It keeps the entry's `sensitive` flag, and its payload when the result has none, and counts one more retry.
   * It names the subscription's group, so the other groups on the topic do not handle it again.
   */
  #replacement(
    sub: Subscription,
    result: QueueRetryIn<unknown>,
    raw: string,
    fields: string[],
  ): { delayMs: number; member: string } {
    assertDelay('retryInMs', result.retryInMs);
    const encoded =
      result.payload === undefined ? raw : this.#encode(result.payload);
    const sensitive = fieldOf(fields, 'sensitive') === '1';
    return {
      delayMs: Math.ceil(result.retryInMs),
      member: delayedMember(
        encoded,
        sensitive,
        sub.group,
        retriesOf(fields) + 1,
      ).member,
    };
  }

  /**
   * Acks the entry and adds its replacement to the delayed set in one script.
   * Once `unsubscribe` or `stop()` stops waiting, it runs nothing and the entry stays pending, as `#settle` does.
   */
  async #retryLater(
    sub: Subscription,
    id: string,
    replacement: { delayMs: number; member: string },
  ): Promise<void> {
    const ack = sub.ack;
    if (ack !== undefined) {
      try {
        await ack(({ commands }) =>
          retryLater(
            commands,
            { stream: sub.key, delayed: sub.delayedKey },
            { group: sub.group, id },
            replacement,
          ),
        );
      } catch (error) {
        // ioredis puts the script args, payload included, on `error.command`.
        this.#logFailure(
          error instanceof Error && !LifecycleError.is(error)
            ? scrubbed(error, error.message)
            : error,
          'retry script',
          { ...this.#fields(sub), id },
        );
      }
    }
    sub.inflight.delete(id);
  }

  /**
   * A custom decode that threw. It counts as a handler throw: `onError` picks the disposition, and a retry at the ceiling gives up.
   * The handler is not called.
   */
  async #decodeFailed(
    sub: Subscription,
    id: string,
    deliveries: number,
    fields: string[],
    raw: string,
    error: unknown,
  ): Promise<void> {
    // The cause keeps a thrown value that is not an Error, such as an issues array. A sensitive entry gets none, since it can quote the payload.
    this.#logDecodeFailure(
      sub,
      id,
      fieldOf(fields, 'sensitive') === '1'
        ? new Error('queue: decode failed')
        : new Error('queue: decode failed', { cause: error }),
    );
    if (
      sub.onError === 'retry' &&
      retryExhausted(deliveries, sub.maxDeliveries)
    ) {
      await this.#giveUp(
        sub,
        id,
        deliveries,
        fields,
        { reason: 'decode-failed', raw },
        this.#decodeError(fields, error),
      );
      return;
    }
    await this.#settle(sub, id, sub.onError);
  }

  #tryDecode(
    raw: string,
  ): { ok: true; value: unknown } | { ok: false; error: unknown } {
    try {
      return { ok: true, value: this.#decode(raw) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  /** A decode error can quote the raw payload. A sensitive entry gets a generic one. */
  #decodeError(fields: string[], error: unknown): Error {
    if (fieldOf(fields, 'sensitive') === '1' || !(error instanceof Error)) {
      return new Error('queue: decode failed');
    }
    return error;
  }

  #logDecodeFailure(sub: Subscription, id: string, logged: Error): void {
    this.#logger.error(logged, {
      adapter: ADAPTER,
      topic: sub.topic,
      group: sub.group,
      id,
    });
  }

  #decodeParked(fields: string[], raw: string): unknown {
    return fieldOf(fields, 'sensitive') === '1'
      ? { reason: 'decode-failed', sensitive: true }
      : { reason: 'decode-failed', raw };
  }

  /** Logs, parks when a sink is set, then acknowledges. A failed park still acknowledges. */
  async #giveUp(
    sub: Subscription,
    id: string,
    deliveries: number,
    fields: string[],
    entry:
      | { reason: 'deliveries-exhausted'; payload: unknown }
      | { reason: 'decode-failed'; raw: string },
    thrown?: unknown,
  ): Promise<void> {
    this.#logger.error(new Error('queue: deliveries exhausted'), {
      adapter: ADAPTER,
      topic: sub.topic,
      group: sub.group,
      id,
      deliveries,
    });
    const sensitive = fieldOf(fields, 'sensitive') === '1';
    await this.#parkDeliver(sub, id, {
      payload: sensitive ? { reason: entry.reason, sensitive: true } : entry,
      error: exhaustedError(thrown),
      attempts: deliveries,
    });
    await this.#settle(sub, id, 'ack');
  }

  /** Once `unsubscribe` or `stop()` stops waiting, a handler that returns does not `XACK`. Its entry stays pending for another consumer. */
  async #settle(
    sub: Subscription,
    id: string,
    disposition: QueueDisposition,
  ): Promise<void> {
    const ack = sub.ack;
    if (ack === undefined || disposition === 'retry') {
      sub.inflight.delete(id);
      return;
    }
    try {
      await ack(({ commands }) => commands.xack(sub.key, sub.group, id));
    } catch (error) {
      this.#logFailure(error, 'XACK', {
        ...this.#fields(sub),
        id,
      });
    }
    sub.inflight.delete(id);
  }

  async #heartbeat(sub: Subscription): Promise<void> {
    if (sub.abort.signal.aborted) return;
    const ids = [...sub.inflight];
    if (ids.length === 0) return;
    try {
      await this.#lifecycle.run('subscribe', ({ commands }) =>
        commands.xclaim(sub.key, sub.group, sub.consumer, 0, ...ids, 'JUSTID'),
      );
    } catch (error) {
      this.#logFailure(error, 'XCLAIM', this.#fields(sub));
    }
  }

  /**
   * Claims idle entries into free slots, resuming at the cursor the last run left.
   * It claims again while a full batch comes back, and ends on a short batch or when the scan wraps to `0-0`.
   */
  async #recover(sub: Subscription): Promise<void> {
    try {
      while (!sub.abort.signal.aborted) {
        const count = Math.min(this.#batch, await this.#freeSlots(sub));
        if (count === 0) return;
        const reply = await this.#lifecycle.run('subscribe', ({ commands }) =>
          commands.xautoclaim(
            sub.key,
            sub.group,
            sub.consumer,
            this.#visibilityMs,
            sub.claimCursor,
            'COUNT',
            count,
          ),
        );
        sub.claimCursor = typeof reply[0] === 'string' ? reply[0] : '0-0';
        // Redis 7 lists deleted ids as a third element and drops them itself. Redis 6.2 returns each as `nil` and keeps it pending.
        const claimed = Array.isArray(reply[1]) ? (reply[1] as unknown[]) : [];
        const entries = claimed.filter(isStreamEntry);
        if (entries.length < claimed.length) {
          await this.#lifecycle.run('subscribe', ({ commands }) =>
            ackDeleted(commands, sub.key, sub.group, sub.consumer),
          );
        }
        await this.#handleBatch(
          sub,
          entries.filter(([id]) => !sub.inflight.has(id)),
        );
        if (claimed.length < count || sub.claimCursor === '0-0') return;
      }
    } catch (error) {
      if (isNoGroup(error) && !sub.abort.signal.aborted) {
        sub.claimCursor = '0-0';
        await this.#restoreGroup(sub);
        return;
      }
      this.#logFailure(error, 'XAUTOCLAIM', this.#fields(sub));
    }
  }

  /** Moves the due delayed entries of every subscribed topic into its stream, in one script. */
  async #promote(): Promise<void> {
    const topics = [...this.#topics.values()];
    if (topics.length === 0) return;
    let replies: Array<number | Error>;
    try {
      replies = await this.#lifecycle.run('subscribe', ({ commands }) =>
        promoteDue(
          commands,
          this.#keyPrefix,
          topics.map((topic) => ({
            topic: topic.name,
            delayed: topic.delayedKey,
            stream: topic.key,
          })),
          PROMOTE_MAX,
        ),
      );
    } catch (error) {
      this.#logFailure(error, 'promote script', {
        adapter: ADAPTER,
        connection: 'commands',
      });
      return;
    }
    topics.forEach((topic, i) => {
      const reply = replies[i];
      if (reply instanceof Error) {
        this.#logFailure(reply, 'promote script', this.#topicFields(topic));
        return;
      }
      this.#noteHeld(topic, reply === -1);
    });
  }

  /** Logs an error once the stream has been at its back-pressure mark for `HELD_LOG_MS`, then once every `HELD_LOG_MS` while it stays there. */
  #noteHeld(topic: Topic, held: boolean): void {
    if (!held) {
      topic.heldSince = undefined;
      topic.heldLoggedAt = undefined;
      return;
    }
    const now = Date.now();
    topic.heldSince ??= now;
    if (now - topic.heldSince < HELD_LOG_MS) return;
    if (
      topic.heldLoggedAt !== undefined &&
      now - topic.heldLoggedAt < HELD_LOG_MS
    ) {
      return;
    }
    topic.heldLoggedAt = now;
    this.#logger.error(
      new Error(
        'queue: delayed entries are waiting because the stream is at its back-pressure mark, 90% of maxLen',
      ),
      { ...this.#topicFields(topic), heldMs: now - topic.heldSince },
    );
  }

  /** Recreates a group deleted under a running subscription. Logs a failure and returns false, unless the queue is stopping. */
  async #restoreGroup(sub: Subscription): Promise<boolean> {
    try {
      await this.#lifecycle.run('subscribe', ({ commands }) =>
        createGroup(commands, sub.key, sub.group, sub.startId),
      );
      return true;
    } catch (error) {
      this.#logFailure(error, 'XGROUP CREATE', this.#fields(sub));
      // After stop(), the read loop sees the abort and ends.
      return LifecycleError.is(error);
    }
  }

  /** Cleans every topic this process published or subscribes to. The choice is in Redis, so a subscriber cleans a topic whose publisher is gone. */
  async #cleanAll(): Promise<void> {
    if (this.#cleaning) return;
    this.#cleaning = true;
    try {
      const subscribed = [...this.#topics.values()].map((topic) => topic.name);
      for (const topic of new Set([...this.#published.keys(), ...subscribed])) {
        await this.#clean(topic);
      }
    } finally {
      this.#cleaning = false;
    }
  }

  /** Saves this process's choice when it publishes to the topic, then removes what the saved choice says to. A failure is logged. */
  async #clean(topic: string): Promise<void> {
    const stream = this.#key(topic);
    const fields = { adapter: ADAPTER, connection: 'commands', topic };
    try {
      const report = await this.#lifecycle.run('clean', ({ commands }) =>
        cleanTopic(
          commands,
          {
            stream,
            delayed: this.#delayedKey(topic),
            settings: this.#keyPrefix,
          },
          {
            topic,
            publisher: this.#published.has(topic)
              ? {
                  retention: this.#retention,
                  startedMsAgo: performance.now() - this.#startedAt,
                }
              : undefined,
            subscribed: this.#topics.has(stream),
          },
        ),
      );
      this.#logReport(topic, report, fields);
    } catch (error) {
      this.#logFailure(error, 'cleanup script', fields);
    }
  }

  #logReport(
    topic: string,
    report: CleanTopicReport,
    fields: Record<string, unknown>,
  ): void {
    if (report.replaced !== undefined) {
      this.#logger.warn(
        'queue: another publisher of this topic has a different keepUnfinishedFor or maxLen. The most recently started one is used.',
        { ...fields, previous: report.replaced, current: this.#retention },
      );
    }
    if (report.lost > 0 || report.lostDelayed > 0) {
      this.#logger.warn(
        'queue: removed messages that were not finished within keepUnfinishedFor',
        {
          ...fields,
          removed: report.lost,
          removedDelayed: report.lostDelayed,
          groups: report.behind,
        },
      );
    }
    if (report.capped && this.#logDue(`capped:${topic}`, HELD_LOG_MS)) {
      this.#logger.error(
        new Error(
          'queue: the topic is at maxLen, and each publish deletes messages that are not finished',
        ),
        { ...fields, group: report.slowest },
      );
    }
    if (
      report.waiting >= WAITING_WARN &&
      this.#logDue(`waiting:${topic}`, WAITING_LOG_MS)
    ) {
      this.#logger.warn(
        report.slowest === undefined
          ? 'queue: messages are waiting on a topic that has no subscriber'
          : 'queue: many messages are waiting for a group to finish them',
        { ...fields, waiting: report.waiting, group: report.slowest },
      );
    }
  }

  /** Whether a repeated warning is due. It counts the warning as logged when it is. */
  #logDue(name: string, everyMs: number): boolean {
    const now = Date.now();
    const last = this.#loggedAt.get(name);
    if (last !== undefined && now - last < everyMs) return false;
    this.#loggedAt.set(name, now);
    return true;
  }

  /**
   * Logs a failed background command. Redis may have run one that `stop()` cut short, so `StoppedBeforeReply` goes to `warn`.
   * `NotStarted`, `Starting`, and `Stopped` mean the queue was not running, which is not a failure.
   */
  #logFailure(
    error: unknown,
    command: string,
    fields: Record<string, unknown>,
  ): void {
    if (LifecycleError.is(error)) {
      if (error.code === 'StoppedBeforeReply') {
        this.#logger.warn(
          `queue: stop() stopped waiting before Redis replied to the ${command}. Redis may or may not have run it.`,
          { ...fields, code: error.code },
        );
      }
      return;
    }
    this.#logger.error(
      error instanceof Error ? error : new Error(`queue: ${command} failed`),
      fields,
    );
  }

  /** Log fields for a command a subscription sends. Every one goes on the commands connection. */
  #fields(sub: Subscription): Record<string, unknown> {
    return {
      adapter: ADAPTER,
      connection: 'commands',
      topic: sub.topic,
      group: sub.group,
    };
  }

  #topicFields(topic: Topic): Record<string, unknown> {
    return { adapter: ADAPTER, connection: 'commands', topic: topic.name };
  }

  /** The handler call of `sub` that is the caller and has not yet returned, if there is one. */
  #callerOf(sub: Subscription): HandlerCall | undefined {
    const call = this.#handling.getStore();
    return call?.active === true && call.sub === sub ? call : undefined;
  }

  #key(topic: string): string {
    return `${this.#keyPrefix}${topic}`;
  }

  #delayedKey(topic: string): string {
    return `${this.#delayedPrefix}${topic}`;
  }
}

/** Waits longer after each failed read, up to 5 seconds. */
function backoffMs(failures: number): number {
  return Math.min(1000 * failures, 5000);
}
