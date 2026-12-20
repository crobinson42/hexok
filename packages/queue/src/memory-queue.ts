import { Adapter } from 'hexok';
import {
  assertMaxDeliveries,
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
} from './queue.js';

export interface MemoryQueueOptions {
  /**
   * `'manual'` delivers only when the test calls `drain()` or `advance()`. `'onPublish'` also drains after each publish and subscribe.
   * Default `'manual'`.
   */
  readonly deliver?: 'manual' | 'onPublish';
  /** How long an entry a handler retried waits on the clock before it is delivered again. Positive. Default 30,000. */
  readonly visibilityMs?: number;
  /** The clock's start, in milliseconds. Default 0. */
  readonly now?: number;
}

/** A call to `publish`. `payload` is as the handler will read it, after the round trip through JSON. */
export interface MemoryQueuePublished {
  readonly id: string;
  readonly topic: string;
  readonly payload: unknown;
  readonly sensitive: boolean;
  readonly delayMs: number;
}

/** What became of one handler call. `retryIn` is a returned `{ retryInMs }`. `exhausted` is a retry at the delivery ceiling. */
export type MemoryQueueOutcome = QueueDisposition | 'retryIn' | 'exhausted';

/** One handler call, in the order they ran. An entry given up on without a call is in `gaveUp` only. */
export interface MemoryQueueHandoff {
  readonly topic: string;
  readonly group: string;
  readonly id: string;
  readonly deliveries: number;
  readonly retries: number;
  readonly payload: unknown;
  readonly outcome: MemoryQueueOutcome;
  /** What the handler threw, when it threw. */
  readonly error?: unknown;
}

/** An entry the queue acknowledged without a success: it ran out of deliveries, or had no JSON payload. */
export interface MemoryQueueGaveUp {
  readonly topic: string;
  readonly group: string;
  readonly id: string;
  readonly reason: 'deliveries-exhausted' | 'decode-failed';
  readonly deliveries: number;
  /** Left out for a sensitive entry, as quarantine leaves it out. */
  readonly payload?: unknown;
  readonly sensitive: boolean;
}

interface Entry {
  readonly id: string;
  readonly stamp: number;
  readonly seq: number;
  /** The JSON text. Empty for a payload that has none, such as `undefined`. */
  readonly raw: string;
  readonly sensitive: boolean;
  /** The group a retry replacement belongs to. Every other group skips it. */
  readonly group: string | undefined;
  readonly retries: number;
}

interface Delayed extends Omit<Entry, 'stamp' | 'seq'> {
  readonly dueAt: number;
}

interface Pending {
  deliveries: number;
  /** The clock time it can be delivered again. `Infinity` while a handler holds it. */
  readyAt: number;
}

interface Group {
  /** The index in the topic's entries of the next one the group has not read. */
  cursor: number;
  readonly pending: Map<string, Pending>;
}

interface Topic {
  readonly entries: Entry[];
  readonly delayed: Delayed[];
  readonly groups: Map<string, Group>;
  lastStamp: number;
  lastSeq: number;
}

interface Subscription {
  readonly topic: string;
  readonly group: string;
  readonly state: Group;
  readonly maxDeliveries: QueueMaxDeliveries;
  readonly onError: QueueDisposition;
  readonly concurrency: number;
  readonly handler: QueueHandler<unknown>;
}

interface Claim {
  readonly entry: Entry;
  readonly deliveries: number;
}

/** The most rounds one `drain()` or `advance()` runs. A round is every handler that is ready at the clock's time. */
const MAX_ROUNDS = 10_000;

/** `<ms>` or `<ms>-<seq>`, as XGROUP CREATE reads a stream id. */
const STREAM_ID = /^\d+(?:-\d+)?$/;

function assertDelay(name: 'delayMs' | 'retryInMs', value: number): void {
  if (Number.isFinite(value) && value >= 0) return;
  throw new Error(`queue: ${name} must be a finite number, zero or more`);
}

/** The JSON text of a payload. A payload JSON cannot hold, such as a bigint or a cycle, throws the `TypeError` `JSON.stringify` throws, as in Redis. `undefined` has no text, and is empty as it is in Redis. */
function encode(payload: unknown): string {
  return JSON.stringify(payload) ?? '';
}

function compareIds(a: string, b: string): number {
  const [aStamp = 0, aSeq = 0] = a.split('-').map(Number);
  const [bStamp = 0, bSeq = 0] = b.split('-').map(Number);
  return aStamp - bStamp || aSeq - bSeq;
}

/**
 * A queue that runs in the process, for tests. It follows the port as `@hexok/queue-redis` does: groups with cursors,
 * `maxDeliveries`, `onError`, `concurrency`, `delayMs`, and `{ retryInMs }` replacements that carry `retries`.
 * Payloads go through JSON, so a handler reads what Redis would give it. Time is a clock the test moves with `advance()`.
 *
 * It never waits on a timer. `drain()` delivers every entry that is ready now, and a `'retry'` is ready again `visibilityMs` later.
 * Within one round, each subscribed group's ready entries go to their handlers at the same time, and up to `concurrency` of one subscription's do,
 * as on Redis. Groups are not run one after another, so a race between two groups shows up in a test.
 * A test that expects a retried entry to settle calls `advance(ms)` past the retry delay. `drain()` does not move the clock.
 * A handler that returns `{ retryInMs: 0 }` every time makes an entry that is ready at once, again and again, so `drain()` and `advance()`
 * stop after 10,000 rounds and reject. It does not model a crash, a second consumer in one group, or `keepUnfinishedFor`.
 *
 * Like `RedisQueue`, it rejects `publish` and `subscribe` before `start()` and after `stop()`.
 */
export class MemoryQueue extends Adapter(Queue) {
  /** Every call to `publish`. A retry replacement is not one. */
  readonly published: MemoryQueuePublished[] = [];
  /** Every handler call, in order. */
  readonly handoffs: MemoryQueueHandoff[] = [];
  /** Every entry given up on. */
  readonly gaveUp: MemoryQueueGaveUp[] = [];
  readonly #deliver: 'manual' | 'onPublish';
  readonly #visibilityMs: number;
  readonly #topics = new Map<string, Topic>();
  readonly #subs = new Map<string, Subscription>();
  #now: number;
  #delayedCount = 0;
  #state: 'idle' | 'ready' | 'stopped' = 'idle';
  /** Runs one at a time, so a drain and an advance never overlap. */
  #tail: Promise<void> = Promise.resolve();

  constructor(options: MemoryQueueOptions = {}) {
    super();
    this.#deliver = options.deliver ?? 'manual';
    this.#visibilityMs = options.visibilityMs ?? 30_000;
    this.#now = options.now ?? 0;
    if (!Number.isFinite(this.#visibilityMs) || this.#visibilityMs <= 0) {
      throw new Error('memory queue: visibilityMs must be a positive number');
    }
    if (!Number.isFinite(this.#now)) {
      throw new Error('memory queue: now must be a finite number');
    }
  }

  /** Opens the queue. `publish` and `subscribe` reject until it is. */
  override async start(): Promise<void> {
    this.#state = 'ready';
  }

  /** The clock, in milliseconds. */
  get now(): number {
    return this.#now;
  }

  /**
   * Entries not finished: for each group, the entries it has not read and the ones it holds pending,
   * and each delayed entry once. An entry another group's retry owns does not count for this one.
   */
  get waiting(): number {
    let count = 0;
    for (const topic of this.#topics.values()) {
      count += topic.delayed.length;
      for (const [name, group] of topic.groups) {
        count += group.pending.size;
        for (const entry of topic.entries.slice(group.cursor)) {
          if (entry.group === undefined || entry.group === name) count += 1;
        }
      }
    }
    return count;
  }

  async publish(
    topic: string,
    payload: unknown,
    options: QueuePublishOptions = {},
  ): Promise<string> {
    this.#assertReady('publish');
    const delayMs = options.delayMs ?? 0;
    assertDelay('delayMs', delayMs);
    const raw = encode(payload);
    const sensitive = options.sensitive === true;
    const state = this.#topic(topic);
    let id: string;
    if (delayMs > 0) {
      id = this.#addDelayed(state, {
        dueAt: this.#now + Math.ceil(delayMs),
        raw,
        sensitive,
        group: undefined,
        retries: 0,
      });
    } else {
      id = this.#append(state, {
        raw,
        sensitive,
        group: undefined,
        retries: 0,
      });
    }
    this.published.push({
      id,
      topic,
      payload: raw === '' ? undefined : JSON.parse(raw),
      sensitive,
      delayMs,
    });
    this.#autoDrain();
    return id;
  }

  async subscribe<T>(
    topic: string,
    options: QueueSubscribeOptions<T>,
  ): Promise<void> {
    const group = options.consumerGroup;
    const key = `${topic}\0${group}`;
    if (this.#subs.has(key)) {
      throw new Error(`queue: already subscribed to ${topic} group ${group}`);
    }
    assertMaxDeliveries(options.maxDeliveries);
    const concurrency = options.concurrency ?? 1;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error('queue: concurrency must be a positive integer');
    }
    // As in Redis, a bad `startFrom` rejects before the group exists.
    const startAfter = startAfterOf(options.startFrom);
    this.#assertReady('subscribe');
    const state = this.#topic(topic);
    // As in Redis, a group that exists keeps its place, and `startFrom` only places a new one.
    let entry = state.groups.get(group);
    if (entry === undefined) {
      entry = {
        cursor: cursorFor(state, options.startFrom, startAfter),
        pending: new Map(),
      };
      state.groups.set(group, entry);
    }
    this.#subs.set(key, {
      topic,
      group,
      state: entry,
      maxDeliveries: options.maxDeliveries,
      onError: options.onError ?? 'retry',
      concurrency,
      handler: options.handler as QueueHandler<unknown>,
    });
    this.#autoDrain();
  }

  async unsubscribe(
    topic: string,
    options: { readonly consumerGroup: string },
  ): Promise<void> {
    this.#subs.delete(`${topic}\0${options.consumerGroup}`);
  }

  /**
   * Delivers every entry that is ready at the clock's time, and every handler that follows from it, until nothing is ready.
   * It rejects after 10,000 rounds. The usual cause is a handler that returns `{ retryInMs: 0 }` every time.
   */
  drain(): Promise<void> {
    return this.#enqueue(() => this.#settle({ left: MAX_ROUNDS }));
  }

  /**
   * Moves the clock forward `ms`, stopping at each time something comes due, a delayed entry or a retry, and draining there.
   * Handlers see the clock at the time of their delivery. Like `drain()`, it rejects after 10,000 rounds, counting each stop.
   */
  advance(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new Error(
        'memory queue: advance needs a finite number, zero or more',
      );
    }
    return this.#enqueue(async () => {
      const target = this.#now + ms;
      const budget = { left: MAX_ROUNDS };
      for (;;) {
        await this.#settle(budget);
        const next = this.#nextDue();
        if (next === undefined || next > target) break;
        this.#now = next;
      }
      this.#now = target;
      await this.#settle(budget);
    });
  }

  /** Waits for a drain in progress, including one `'onPublish'` started, and ends every subscription. */
  override async stop(): Promise<void> {
    await this.#tail;
    this.#subs.clear();
    this.#state = 'stopped';
  }

  /** The same words `RedisQueue` uses, so a test of a call before `start()` reads alike over either. */
  #assertReady(operation: string): void {
    if (this.#state === 'ready') return;
    throw new Error(
      this.#state === 'idle'
        ? `queue: not started. Call and await start() before ${operation}().`
        : `queue: stop() was called. Call start() again before ${operation}().`,
    );
  }

  #topic(name: string): Topic {
    let topic = this.#topics.get(name);
    if (topic === undefined) {
      topic = {
        entries: [],
        delayed: [],
        groups: new Map(),
        lastStamp: -1,
        lastSeq: 0,
      };
      this.#topics.set(name, topic);
    }
    return topic;
  }

  /** Adds an entry to the stream with the next id, `<clock>-<sequence>`, as Redis does. */
  #append(topic: Topic, entry: Omit<Entry, 'id' | 'stamp' | 'seq'>): string {
    const stamp = Math.max(this.#now, topic.lastStamp);
    const seq = stamp === topic.lastStamp ? topic.lastSeq + 1 : 0;
    topic.lastStamp = stamp;
    topic.lastSeq = seq;
    const id = `${stamp}-${seq}`;
    topic.entries.push({ ...entry, id, stamp, seq });
    return id;
  }

  #addDelayed(topic: Topic, entry: Omit<Delayed, 'id'>): string {
    this.#delayedCount += 1;
    const id = `delayed-${this.#delayedCount}`;
    topic.delayed.push({ ...entry, id });
    return id;
  }

  #autoDrain(): void {
    if (this.#deliver === 'onPublish') void this.drain();
  }

  #enqueue(run: () => Promise<void>): Promise<void> {
    const next = this.#tail.then(run);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  /** The next time a delayed entry or a retry comes due after the clock. */
  #nextDue(): number | undefined {
    let next: number | undefined;
    const consider = (time: number): void => {
      if (time > this.#now && Number.isFinite(time)) {
        next = next === undefined ? time : Math.min(next, time);
      }
    };
    for (const topic of this.#topics.values()) {
      for (const delayed of topic.delayed) consider(delayed.dueAt);
    }
    for (const sub of this.#subs.values()) {
      for (const pending of sub.state.pending.values()) {
        consider(pending.readyAt);
      }
    }
    return next;
  }

  async #settle(budget: { left: number }): Promise<void> {
    for (;;) {
      budget.left -= 1;
      if (budget.left < 0) {
        throw new Error(
          `memory queue: drain did not settle after ${MAX_ROUNDS} rounds. A handler that keeps retrying with no delay, such as one that always returns { retryInMs: 0 }, is the likely cause.`,
        );
      }
      this.#promote();
      let ran = false;
      await Promise.all(
        [...this.#subs.values()].map(async (sub) => {
          if (await this.#work(sub)) ran = true;
        }),
      );
      if (!ran) return;
    }
  }

  /** Moves the delayed entries that are due into their streams, earliest first. */
  #promote(): void {
    for (const topic of this.#topics.values()) {
      const due = topic.delayed
        .filter((entry) => entry.dueAt <= this.#now)
        .sort((a, b) => a.dueAt - b.dueAt);
      if (due.length === 0) continue;
      topic.delayed.splice(
        0,
        topic.delayed.length,
        ...topic.delayed.filter((entry) => entry.dueAt > this.#now),
      );
      for (const entry of due) {
        this.#append(topic, {
          raw: entry.raw,
          sensitive: entry.sensitive,
          group: entry.group,
          retries: entry.retries,
        });
      }
    }
  }

  /** Runs `concurrency` workers over the subscription's ready entries. Resolves whether any handler ran. */
  async #work(sub: Subscription): Promise<boolean> {
    let ran = false;
    const worker = async (): Promise<void> => {
      for (let claim = this.#claim(sub); claim; claim = this.#claim(sub)) {
        ran = true;
        await this.#handle(sub, claim);
      }
    };
    await Promise.all(Array.from({ length: sub.concurrency }, worker));
    return ran;
  }

  /** The next entry for the subscription: one held for a retry that is due, then the next unread one. */
  #claim(sub: Subscription): Claim | undefined {
    if (this.#subs.get(`${sub.topic}\0${sub.group}`) !== sub) return undefined;
    const topic = this.#topic(sub.topic);
    for (const [id, pending] of sub.state.pending) {
      if (pending.readyAt > this.#now) continue;
      const entry = topic.entries.find((candidate) => candidate.id === id);
      pending.deliveries += 1;
      pending.readyAt = Number.POSITIVE_INFINITY;
      if (entry !== undefined) return { entry, deliveries: pending.deliveries };
      sub.state.pending.delete(id);
    }
    while (sub.state.cursor < topic.entries.length) {
      const entry = topic.entries[sub.state.cursor++] as Entry;
      // A retry replacement belongs to the group that returned it.
      if (entry.group !== undefined && entry.group !== sub.group) continue;
      sub.state.pending.set(entry.id, {
        deliveries: 1,
        readyAt: Number.POSITIVE_INFINITY,
      });
      return { entry, deliveries: 1 };
    }
    return undefined;
  }

  async #handle(sub: Subscription, claim: Claim): Promise<void> {
    const { entry, deliveries } = claim;
    const base = {
      topic: sub.topic,
      group: sub.group,
      id: entry.id,
      deliveries,
      retries: entry.retries,
    };
    if (entry.raw === '') {
      // An entry with no JSON is parked and acknowledged at once, without the handler, as the Redis default decode does.
      this.#finish(sub, entry, deliveries, 'decode-failed');
      return;
    }
    const payload = JSON.parse(entry.raw) as unknown;
    let returned: QueueDisposition | QueueRetryIn<unknown> | void;
    let threw = false;
    let error: unknown;
    let replacement: Omit<Delayed, 'id'> | undefined;
    try {
      returned = await sub.handler({
        id: entry.id,
        topic: sub.topic,
        payload,
        deliveries,
        retries: entry.retries,
      });
      if (typeof returned === 'object' && returned !== null) {
        replacement = this.#replacement(sub, entry, returned);
      }
    } catch (thrown) {
      threw = true;
      error = thrown;
      returned = undefined;
      replacement = undefined;
    }
    const record = (outcome: MemoryQueueOutcome): void => {
      this.handoffs.push({
        ...base,
        payload,
        outcome,
        ...(threw ? { error } : {}),
      });
    };
    if (replacement !== undefined) {
      sub.state.pending.delete(entry.id);
      this.#addDelayed(this.#topic(sub.topic), replacement);
      record('retryIn');
      return;
    }
    const disposition = dispositionOf(
      returned as QueueDisposition | void,
      threw,
      sub.onError,
    );
    if (
      disposition === 'retry' &&
      retryExhausted(deliveries, sub.maxDeliveries)
    ) {
      this.#finish(sub, entry, deliveries, 'deliveries-exhausted');
      record('exhausted');
      return;
    }
    if (disposition === 'retry') {
      const pending = sub.state.pending.get(entry.id);
      if (pending) pending.readyAt = this.#now + this.#visibilityMs;
    } else {
      sub.state.pending.delete(entry.id);
    }
    record(disposition);
  }

  /** The delayed entry that replaces `entry`. A bad delay or a payload JSON cannot hold throws, and counts as a handler throw. */
  #replacement(
    sub: Subscription,
    entry: Entry,
    result: QueueRetryIn<unknown>,
  ): Omit<Delayed, 'id'> {
    assertDelay('retryInMs', result.retryInMs);
    return {
      dueAt: this.#now + Math.ceil(result.retryInMs),
      raw: result.payload === undefined ? entry.raw : encode(result.payload),
      sensitive: entry.sensitive,
      group: sub.group,
      retries: entry.retries + 1,
    };
  }

  /** Acknowledges an entry the queue gave up on, and records why. */
  #finish(
    sub: Subscription,
    entry: Entry,
    deliveries: number,
    reason: MemoryQueueGaveUp['reason'],
  ): void {
    sub.state.pending.delete(entry.id);
    this.gaveUp.push({
      topic: sub.topic,
      group: sub.group,
      id: entry.id,
      reason,
      deliveries,
      sensitive: entry.sensitive,
      ...(entry.sensitive || entry.raw === ''
        ? {}
        : { payload: JSON.parse(entry.raw) }),
    });
  }
}

/**
 * The id a new group starts after, or `undefined` for 'earliest' and 'now'.
 * An id that XGROUP CREATE would refuse rejects here.
 */
function startAfterOf(
  startFrom: QueueStartFrom | undefined,
): string | undefined {
  if (startFrom === undefined || typeof startFrom === 'string')
    return undefined;
  const after =
    'afterTimestampMs' in startFrom
      ? `${startFrom.afterTimestampMs}-0`
      : startFrom.afterStreamId;
  if (!STREAM_ID.test(after)) {
    throw new Error(
      'ERR Invalid stream ID specified as stream command argument',
    );
  }
  return after;
}

function cursorFor(
  topic: Topic,
  startFrom: QueueStartFrom | undefined,
  startAfter: string | undefined,
): number {
  if (startFrom === undefined || startFrom === 'earliest') return 0;
  if (startFrom === 'now' || startAfter === undefined) {
    return topic.entries.length;
  }
  const index = topic.entries.findIndex(
    (entry) => compareIds(entry.id, startAfter) > 0,
  );
  return index === -1 ? topic.entries.length : index;
}
