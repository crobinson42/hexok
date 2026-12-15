import { AsyncLocalStorage } from 'node:async_hooks';
import type { LogSink, StopContext } from '@hexok/ioredis-lifecycle';
import {
  type OrderedHandler,
  OrderedQueueError,
  orderedRetryDelay,
} from '@hexok/ordered-queue';
import type { Redis } from 'ioredis';
import { claim, type Grant, type Group, renew, settle } from './store.js';

export type Commands = { commands: Redis };
type Run = StopContext<Commands>['run'];

interface WorkerOptions {
  readonly run: Run;
  readonly topic: string;
  readonly group: Group;
  readonly concurrency: number;
  readonly handler: OrderedHandler<unknown>;
  readonly leaseMs: number;
  readonly attemptTimeoutMs: number;
  readonly stopTimeoutMs: number;
  readonly logger: LogSink;
  readonly retired: () => void;
}

interface Attempt {
  readonly grant: Grant;
  readonly abort: AbortController;
  readonly timeout: number;
  until: number;
  timer?: NodeJS.Timeout;
}

const handling = new AsyncLocalStorage<Attempt>();

/** One poller and one heartbeat per subscription, regardless of backlog or worker slots. */
export class Worker {
  readonly #options: WorkerOptions;
  readonly #active = new Map<Attempt, Promise<void>>();
  readonly #closed = new AbortController();
  readonly #heartbeat: NodeJS.Timeout;
  #run: Run;
  #polling = false;
  #renewing = false;
  #idleMs = 10;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: WorkerOptions) {
    this.#options = options;
    this.#run = options.run;
    this.#heartbeat = setInterval(
      () => void this.#renew(),
      Math.max(1, Math.floor(options.leaseMs / 3)),
    );
    this.#schedule(0);
  }

  #fields(grant?: Grant) {
    return {
      adapter: 'ordered-queue',
      topic: this.#options.topic,
      group: this.#options.group.consumerGroup,
      ...(grant && { id: grant.id, deliveries: grant.deliveries }),
    };
  }

  #schedule(ms: number) {
    if (
      this.#closed.signal.aborted ||
      this.#polling ||
      this.#active.size >= this.#options.concurrency
    )
      return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#poll(), ms);
  }

  async #poll() {
    this.#polling = true;
    const { group, leaseMs, concurrency, logger } = this.#options;
    let nextDue = Infinity;
    try {
      while (!this.#closed.signal.aborted && this.#active.size < concurrency) {
        const start = performance.now();
        const grant = await this.#run(
          'subscribe',
          ({ commands }) => claim(commands, group, leaseMs),
          { signal: this.#closed.signal },
        );
        if (this.#closed.signal.aborted || grant === 'idle') break;
        if (typeof grant === 'number') {
          nextDue = grant;
          break;
        }
        this.#idleMs = 10;
        if (grant === 'blocked')
          logger.error(
            'ordered-queue: expired final delivery blocked',
            this.#fields(),
          );
        if (typeof grant === 'string') continue;
        // The Redis clock decides ownership. Locally subtract the whole round trip.
        if (performance.now() >= start + leaseMs) continue;
        this.#dispatch(grant, start + leaseMs);
      }
    } catch (error) {
      if (this.#closed.signal.aborted) return;
      logger.error(
        error instanceof Error ? error : 'ordered-queue: claim failed',
        this.#fields(),
      );
      if (OrderedQueueError.is(error) && error.code === 'StaleGroup')
        this.#options.retired();
    } finally {
      this.#polling = false;
      this.#schedule(
        Math.min(nextDue, this.#idleMs * (0.8 + Math.random() * 0.2)),
      );
      this.#idleMs = Math.min(250, this.#idleMs * 2);
    }
  }

  #dispatch(grant: Grant, until: number) {
    const attempt: Attempt = {
      grant,
      until,
      abort: new AbortController(),
      timeout: performance.now() + this.#options.attemptTimeoutMs,
    };
    this.#watch(attempt);
    // Register the attempt before calling user code. A handler may stop its own worker.
    const task = Promise.resolve()
      .then(() => this.#deliver(attempt))
      .catch((error: unknown) => {
        this.#options.logger.error(
          error instanceof Error ? error : 'ordered-queue: settlement failed',
          this.#fields(grant),
        );
      })
      .finally(() => {
        clearTimeout(attempt.timer);
        this.#active.delete(attempt);
        this.#schedule(0);
      });
    this.#active.set(attempt, task);
  }

  #valid(attempt: Attempt) {
    if (attempt.abort.signal.aborted || !this.#active.has(attempt))
      return false;
    if (performance.now() < Math.min(attempt.timeout, attempt.until))
      return true;
    attempt.abort.abort();
    this.#options.logger.error(
      'ordered-queue: attempt or lease expired',
      this.#fields(attempt.grant),
    );
    return false;
  }

  #watch(attempt: Attempt) {
    clearTimeout(attempt.timer);
    const remaining =
      Math.min(attempt.timeout, attempt.until) - performance.now();
    attempt.timer = setTimeout(() => {
      if (this.#valid(attempt)) this.#watch(attempt);
    }, Math.ceil(remaining));
  }

  async #renew() {
    if (this.#renewing || !this.#active.size) return;
    this.#renewing = true;
    const { group, leaseMs, logger } = this.#options;
    try {
      const active = [...this.#active.keys()];
      for (let i = 0; i < active.length; i += 64) {
        const batch = active.slice(i, i + 64).filter((a) => this.#valid(a));
        if (!batch.length) continue;
        const start = performance.now();
        const owned = await this.#run('subscribe', ({ commands }) =>
          renew(
            commands,
            group,
            batch.map((a) => a.grant),
            leaseMs,
          ),
        );
        batch.forEach((attempt, index) => {
          if (!this.#valid(attempt)) return;
          if (!owned[index]) {
            attempt.abort.abort();
            return;
          }
          attempt.until = start + leaseMs;
          this.#watch(attempt);
        });
      }
    } catch (error) {
      // Leave the last confirmed deadlines in place. Their timers abort the handlers.
      logger.error(
        error instanceof Error ? error : 'ordered-queue: renewal failed',
        this.#fields(),
      );
    } finally {
      this.#renewing = false;
    }
  }

  async #deliver(attempt: Attempt) {
    if (!this.#valid(attempt)) return;
    const { grant, abort } = attempt;
    const { id, orderingKey, deliveries } = grant;
    const { group, topic, handler, logger } = this.#options;
    let payload: unknown;
    try {
      payload = JSON.parse(grant.payload);
    } catch {
      await this.#run('subscribe', ({ commands }) =>
        settle(commands, group, grant, 'decode'),
      );
      logger.error(
        'ordered-queue: payload cannot be decoded',
        this.#fields(grant),
      );
      return;
    }
    let delay: number | undefined;
    try {
      const result = await handling.run(attempt, () =>
        handler({
          id,
          orderingKey,
          topic,
          deliveries,
          payload,
          signal: abort.signal,
        }),
      );
      delay = orderedRetryDelay(result, deliveries);
    } catch {
      logger.error('ordered-queue: handler failed', this.#fields(grant));
      delay = orderedRetryDelay('retry', deliveries);
    }
    if (!this.#valid(attempt)) return;
    const result = await this.#run('subscribe', ({ commands }) =>
      settle(commands, group, grant, delay ?? 'ack'),
    );
    if (result === 'blocked')
      logger.error('ordered-queue: deliveries exhausted', this.#fields(grant));
    if (result === 'stale') abort.abort();
  }

  async close(context?: StopContext<Commands>): Promise<void> {
    if (context) this.#run = context.run;
    this.#closed.abort();
    clearTimeout(this.#timer);
    const self = handling.getStore();
    const pending: Promise<void>[] = [];
    for (const [attempt, task] of this.#active) {
      if (attempt === self) attempt.abort.abort();
      else pending.push(task);
    }
    const cancel = () => {
      clearInterval(this.#heartbeat);
      for (const attempt of this.#active.keys()) {
        clearTimeout(attempt.timer);
        attempt.abort.abort();
      }
    };
    context?.signal.addEventListener('abort', cancel, { once: true });
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all(pending),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.#options.stopTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      context?.signal.removeEventListener('abort', cancel);
      cancel();
    }
  }
}
