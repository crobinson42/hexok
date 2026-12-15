import {
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
} from '@hexok/ioredis-lifecycle';
import {
  type BlockedPage,
  type BlockResolution,
  OrderedQueueError as Failure,
  type OrderedGroup,
  type OrderedHandler,
  OrderedQueue,
  type OrderedRegistration,
  type OrderedSubscription,
} from '@hexok/ordered-queue';
import { Adapter } from 'hexok';
import {
  blocked,
  findGroup,
  publish,
  register,
  remove,
  resolveBlock,
} from './store.js';
import { type Commands, Worker } from './worker.js';

export interface RedisOrderedQueueConfig {
  readonly redis: RedisConnection;
  readonly keyPrefix?: string;
  readonly leaseMs?: number;
  readonly attemptTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly logger?: LogSink;
}

function text(name: string, value: string) {
  if (
    typeof value !== 'string' ||
    !value.length ||
    Buffer.from(value).toString() !== value
  ) {
    throw Failure.InvalidInput(`${name} must be a nonempty Unicode string`);
  }
  return value;
}

function positive(name: string, value: number) {
  if (!Number.isInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw Failure.InvalidInput(`${name} must be a positive 32-bit integer`);
  }
  return value;
}

function encode(payload: unknown) {
  try {
    const json = JSON.stringify(payload);
    if (json !== undefined) return json;
  } catch {
    // Do not include a payload or a custom toJSON error in the rejection.
  }
  throw Failure.InvalidInput('The payload cannot be encoded as JSON');
}

export class RedisOrderedQueue extends Adapter(OrderedQueue) {
  readonly #lifecycle: RedisLifecycle<Commands>;
  readonly #workers = new Map<string, Worker>();
  readonly #redis: RedisConnection;
  readonly #prefix: string;
  readonly #leaseMs: number;
  readonly #attemptTimeoutMs: number;
  readonly #stopTimeoutMs: number;
  readonly #logger: LogSink;

  constructor(config: RedisOrderedQueueConfig) {
    super();
    this.#redis = config.redis;
    this.#prefix = text(
      'keyPrefix',
      config.keyPrefix ?? 'hexok:ordered-queue:v1:',
    );
    this.#leaseMs = positive('leaseMs', config.leaseMs ?? 30_000);
    this.#attemptTimeoutMs = positive(
      'attemptTimeoutMs',
      config.attemptTimeoutMs ?? 300_000,
    );
    this.#stopTimeoutMs = positive(
      'stopTimeoutMs',
      config.stopTimeoutMs ?? 10_000,
    );
    this.#logger = config.logger ?? console;
    this.#lifecycle = new RedisLifecycle({
      adapter: 'ordered-queue',
      stopTimeoutMs: this.#stopTimeoutMs,
      startTimeoutMs: config.startTimeoutMs,
      logger: config.logger,
    });
  }

  get state() {
    return this.#lifecycle.state;
  }

  override start() {
    return this.#lifecycle.start(() => ({
      commands: openRedis(this.#redis, {
        autoResendUnfulfilledCommands: false,
      }),
    }));
  }

  override stop() {
    return this.#lifecycle.stop(async (context) => {
      const workers = [...this.#workers.values()];
      this.#workers.clear();
      await Promise.all(workers.map((worker) => worker.close(context)));
    });
  }

  #root(topic: string) {
    const tag = Buffer.from(text('topic', topic)).toString('base64url');
    return `${this.#prefix}{${tag}}:`;
  }

  async registerGroup(topic: string, options: OrderedRegistration) {
    const root = this.#root(topic);
    const consumerGroup = text('consumerGroup', options.consumerGroup);
    const maxDeliveries = positive('maxDeliveries', options.maxDeliveries);
    const group = await this.#lifecycle.run('registerGroup', ({ commands }) =>
      register(commands, root, { consumerGroup, maxDeliveries }),
    );
    return group.generation;
  }

  async removeGroup(
    topic: string,
    options: OrderedGroup & { readonly generation: string },
  ) {
    const root = this.#root(topic);
    const name = text('consumerGroup', options.consumerGroup);
    const generation = text('generation', options.generation);
    await this.#lifecycle.run('removeGroup', ({ commands }) =>
      remove(commands, root, name, generation),
    );
  }

  async publish(
    topic: string,
    payload: unknown,
    options: { readonly orderingKey: string },
  ) {
    this.#lifecycle.assertReady('publish');
    const root = this.#root(topic);
    const key = text('orderingKey', options?.orderingKey);
    const encoded = encode(payload);
    return this.#lifecycle.run('publish', ({ commands }) =>
      publish(commands, root, key, encoded, (atLeast) => {
        this.#logger.warn('ordered-queue: unfinished messages', {
          adapter: 'ordered-queue',
          topic,
          atLeast,
        });
      }),
    );
  }

  async subscribe<T>(topic: string, options: OrderedSubscription<T>) {
    const root = this.#root(topic);
    const name = text('consumerGroup', options.consumerGroup);
    const concurrency = positive('concurrency', options.concurrency ?? 1);
    const handler = options.handler;
    if (typeof handler !== 'function')
      throw Failure.InvalidInput('A handler is required');
    const sub = root + name;
    const group = await this.#lifecycle.run('subscribe', ({ commands }) =>
      findGroup(commands, root, name),
    );
    this.#lifecycle.assertReady('subscribe');
    if (this.#workers.has(sub)) throw Failure.AlreadySubscribed();
    const worker = new Worker({
      topic,
      group,
      concurrency,
      handler: handler as OrderedHandler<unknown>,
      leaseMs: this.#leaseMs,
      attemptTimeoutMs: this.#attemptTimeoutMs,
      stopTimeoutMs: this.#stopTimeoutMs,
      logger: this.#logger,
      run: this.#lifecycle.run.bind(this.#lifecycle),
      retired: () => {
        if (this.#workers.get(sub) === worker) this.#workers.delete(sub);
        void worker.close();
      },
    });
    this.#workers.set(sub, worker);
  }

  async unsubscribe(topic: string, options: OrderedGroup) {
    this.#lifecycle.assertReady('unsubscribe');
    const sub =
      this.#root(topic) + text('consumerGroup', options.consumerGroup);
    const worker = this.#workers.get(sub);
    if (!worker) return;
    await worker.close();
    if (this.#workers.get(sub) === worker) this.#workers.delete(sub);
  }

  async blocked(
    topic: string,
    options: OrderedGroup & { readonly cursor?: string },
  ): Promise<BlockedPage> {
    const root = this.#root(topic);
    const name = text('consumerGroup', options.consumerGroup);
    const cursor = options.cursor;
    return this.#lifecycle.run('blocked', async ({ commands }) =>
      blocked(commands, await findGroup(commands, root, name), cursor),
    );
  }

  async resolve(topic: string, options: BlockResolution) {
    const root = this.#root(topic);
    const consumerGroup = text('consumerGroup', options.consumerGroup);
    const orderingKey = text('orderingKey', options.orderingKey);
    const token = text('token', options.token);
    const action = options.action;
    if (action !== 'skip' && action !== 'retry')
      throw Failure.InvalidInput('Expected retry or skip');
    await this.#lifecycle.run('resolve', async ({ commands }) => {
      const group = await findGroup(commands, root, consumerGroup);
      await resolveBlock(commands, group, {
        consumerGroup,
        orderingKey,
        token,
        action,
      });
    });
  }
}
