import type {
  Queue,
  QueueDisposition,
  QueueMaxDeliveries,
  QueueMessage,
  QueueStartFrom,
} from '@hexok/queue';
import { CodedError } from 'hexok';
import type { ContractDefinition, ContractMessage } from './contract.js';
import { metaOf, readEnvelope } from './envelope.js';
import type { MessageConstructor } from './message.js';

const servicePattern = /^[A-Za-z0-9_-]+$/;

/** Structural logger. `@hexok/logger` and `console` fit it. */
export interface LogSink {
  error(message: string | Error, fields?: Record<string, unknown>): void;
}

/** The default logger. A failure is never silent. Pass a logger to send it elsewhere. */
const consoleSink: LogSink = {
  error: (...args) => console.error(...args),
};

/** Structurally `Quarantine.park`. This package does not import `@hexok/quarantine`. */
export interface ParkInput {
  readonly source: string;
  readonly operation: string;
  readonly subject?: string;
  readonly payload: unknown;
  readonly error: {
    readonly name: string;
    readonly message: string;
    readonly code?: string;
  };
  readonly attempts?: number;
  readonly occurredAt: Date;
  readonly context?: Readonly<Record<string, string>>;
}

export interface ParkSink {
  park(input: ParkInput): Promise<{ id: string }>;
}

/**
 * A constructed `EventHandler` for a message in the contract. `handle` is
 * typed `never` so a mixed array still passes. `EventHandler` types the event.
 */
export interface IntegrationHandler<C extends ContractDefinition> {
  readonly token: string;
  readonly event: ContractMessage<C>;
  handle(event: never, meta: never): Promise<void> | void;
}

export interface SubscribeOptions<C extends ContractDefinition> {
  /** Passed to `Queue.subscribe` for each handler. */
  readonly maxDeliveries: QueueMaxDeliveries;
  /** Passed to `Queue.subscribe` for each handler. */
  readonly startFrom?: QueueStartFrom;
  readonly handlers: readonly IntegrationHandler<C>[];
}

/** One queue subscription that {@link IntegrationSubscriber.subscribe} made. */
export interface Subscription {
  readonly topic: string;
  readonly group: string;
  readonly type: string;
  readonly version: number;
}

interface Plan {
  readonly handler: Pick<IntegrationHandler<ContractDefinition>, 'handle'>;
  readonly message: MessageConstructor;
  readonly subscription: Subscription;
}

/**
 * Subscribes `EventHandler`s to a contract's topics through a `Queue`. Each
 * handler gets its own consumer group, `<service>:<handler token>`.
 *
 * ```ts
 * const billing = new IntegrationSubscriber(Billing, { queue, service: 'crm' });
 * await billing.subscribe({ maxDeliveries: 10, handlers: [new SyncInvoice(deps)] });
 * ```
 */
export class IntegrationSubscriber<C extends ContractDefinition> {
  readonly #contract: C;
  readonly #queue: Queue;
  readonly #service: string;
  readonly #logger: LogSink;
  readonly #quarantine: ParkSink | undefined;
  readonly #topicOf = new Map<MessageConstructor, string>();
  readonly #groups = new Set<string>();

  constructor(
    contract: C,
    deps: {
      readonly queue: Queue;
      /** Name of the consuming service. Prefixes every consumer group. */
      readonly service: string;
      readonly logger?: LogSink;
      readonly quarantine?: ParkSink;
    },
  ) {
    if (
      typeof deps.service !== 'string' ||
      !servicePattern.test(deps.service)
    ) {
      throw new Error(
        `integration-events: service "${String(deps.service)}" must match ${servicePattern}`,
      );
    }
    this.#contract = contract;
    this.#queue = deps.queue;
    this.#service = deps.service;
    this.#logger = deps.logger ?? consoleSink;
    this.#quarantine = deps.quarantine;
    for (const topic of Object.values(contract.topics)) {
      for (const message of topic.messages) {
        this.#topicOf.set(message, topic.name);
      }
    }
  }

  /**
   * Subscribe each handler to the topic of its message. Checks every handler
   * before it subscribes any. Throws when a handler's message is not in the
   * contract, or when two handlers would share a group on one topic.
   *
   * When a queue subscribe fails, the handlers this call already subscribed
   * are unsubscribed and the error is rethrown. A failed subscribe leaves
   * nothing subscribed and can be retried. A group whose unsubscribe also
   * fails stays reserved, so subscribing it again on this instance throws.
   *
   * A delivery of another type or version is acked and skipped. A payload
   * that is not an envelope, or data its schema rejects, is logged, parked
   * when a quarantine sink is set, and dropped. When the park fails, the
   * delivery throws and the queue retries it. With no quarantine sink, it is
   * logged and dropped. A throw from `handle` follows the queue's retry rules.
   */
  async subscribe(options: SubscribeOptions<C>): Promise<Subscription[]> {
    const plans = this.#plan(options.handlers);
    // Reserve every group before any await, so a concurrent call sees them.
    const keys = plans.map(({ subscription }) =>
      groupKey(subscription.topic, subscription.group),
    );
    for (const key of keys) this.#groups.add(key);
    const subscribed: Subscription[] = [];
    try {
      for (const plan of plans) {
        const { topic, group } = plan.subscription;
        await this.#queue.subscribe(topic, {
          consumerGroup: group,
          maxDeliveries: options.maxDeliveries,
          ...(options.startFrom !== undefined
            ? { startFrom: options.startFrom }
            : {}),
          handler: (message) => this.#deliver(plan, message),
        });
        subscribed.push(plan.subscription);
      }
    } catch (error) {
      const stuck = await this.#rollback(subscribed);
      for (const key of keys) {
        if (!stuck.has(key)) this.#groups.delete(key);
      }
      throw error;
    }
    return subscribed;
  }

  /** Checks every handler against the contract and this instance's groups. */
  #plan(handlers: readonly IntegrationHandler<C>[]): Plan[] {
    const planned = new Map<string, Plan>();
    for (const handler of handlers) {
      const message = handler.event as MessageConstructor;
      const topic = this.#topicOf.get(message);
      if (topic === undefined) {
        throw new Error(
          `integration-events: handler "${handler.token}" handles "${message.token}" v${message.version}, which is not in contract "${this.#contract.token}"`,
        );
      }
      const group = `${this.#service}:${handler.token}`;
      const key = groupKey(topic, group);
      const previous = planned.get(key);
      if (previous !== undefined || this.#groups.has(key)) {
        throw new Error(
          `integration-events: group "${group}" on topic "${topic}" is already subscribed. Give each handler its own token`,
        );
      }
      planned.set(key, {
        handler,
        message,
        subscription: {
          topic,
          group,
          type: message.token,
          version: message.version,
        },
      });
    }
    return [...planned.values()];
  }

  /** Unsubscribes each subscription. Resolves the group keys whose unsubscribe failed. */
  async #rollback(
    subscriptions: readonly Subscription[],
  ): Promise<Set<string>> {
    const results = await Promise.allSettled(
      subscriptions.map(({ topic, group }) =>
        this.#queue.unsubscribe(topic, { consumerGroup: group }),
      ),
    );
    const stuck = new Set<string>();
    results.forEach((result, index) => {
      const subscription = subscriptions[index];
      if (result.status === 'fulfilled' || subscription === undefined) return;
      const { topic, group } = subscription;
      stuck.add(groupKey(topic, group));
      this.#logger.error(
        result.reason instanceof Error
          ? result.reason
          : new Error('integration-events: unsubscribe failed'),
        { topic, group },
      );
    });
    return stuck;
  }

  async #deliver(
    plan: Plan,
    delivery: QueueMessage<unknown>,
  ): Promise<QueueDisposition> {
    const envelope = readEnvelope(delivery.payload);
    if (envelope === undefined) {
      await this.#reject(
        plan,
        delivery,
        new Error('integration-events: entry is not an integration event'),
      );
      return 'drop';
    }
    const { message } = plan;
    if (
      envelope.type !== message.token ||
      envelope.version !== message.version
    ) {
      return 'ack';
    }

    let event: object;
    try {
      event = message.parse(envelope.data);
    } catch (error) {
      if (isCodedError(error) && error.code === 'VALIDATION') {
        await this.#reject(plan, delivery, error);
        return 'drop';
      }
      throw error;
    }
    await plan.handler.handle(event as never, metaOf(envelope) as never);
    return 'ack';
  }

  async #reject(
    plan: Plan,
    delivery: QueueMessage<unknown>,
    error: Error,
  ): Promise<void> {
    const { topic, group } = plan.subscription;
    this.#logger.error(error, { topic, group, id: delivery.id });
    if (this.#quarantine === undefined) return;
    try {
      await this.#quarantine.park({
        source: 'integration-events',
        operation: 'deliver',
        subject: `${topic}:${delivery.id}`,
        payload: delivery.payload,
        error: isCodedError(error)
          ? { name: error.name, message: error.message, code: error.code }
          : { name: error.name, message: error.message },
        attempts: delivery.deliveries,
        occurredAt: new Date(),
        context: { group },
      });
    } catch (parkError) {
      const failure =
        parkError instanceof Error
          ? parkError
          : new Error('integration-events: park failed');
      this.#logger.error(failure, { topic, group, id: delivery.id });
      throw failure;
    }
  }
}

/** A contract package can install its own copy of hexok. `instanceof` is false for that copy's errors. */
function isCodedError(error: unknown): error is CodedError {
  if (error instanceof CodedError) return true;
  return (
    error instanceof Error &&
    error.name === 'CodedError' &&
    'code' in error &&
    typeof error.code === 'string'
  );
}

function groupKey(topic: string, group: string): string {
  return `${topic}\0${group}`;
}
