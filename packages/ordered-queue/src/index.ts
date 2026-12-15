import { Errors, Port } from 'hexok';

export class OrderedQueueError extends Errors('ordered-queue', {
  InvalidInput: { message: 'Invalid ordered queue input' },
  NoConsumerGroups: { message: 'Register a group before publishing' },
  UnknownGroup: { message: 'The consumer group is not registered' },
  GroupConflict: { message: 'The group has a different delivery limit' },
  GroupLimit: { message: 'The topic has reached its group limit' },
  GroupBusy: { message: 'The group still has unfinished work' },
  StaleGroup: { message: 'The group registration has changed' },
  AlreadySubscribed: {
    message: 'This instance already subscribes to the group',
  },
  StaleResolution: { message: 'The block has changed or was resolved' },
}) {}

export interface OrderedMessage<T> {
  /** The same broker id for every group and handoff of this entry. */
  readonly id: string;
  readonly topic: string;
  readonly orderingKey: string;
  readonly payload: T;
  /** One-based, including crashed handoffs. A manual retry starts a fresh budget. */
  readonly deliveries: number;
  /** Stop work when this attempt loses ownership. */
  readonly signal: AbortSignal;
}

export type OrderedResult =
  | void
  | 'ack'
  | 'retry'
  | { readonly retryInMs: number };
export type OrderedHandler<T> = (
  message: OrderedMessage<T>,
) => Promise<OrderedResult>;

export interface OrderedGroup {
  readonly consumerGroup: string;
}

export interface OrderedRegistration extends OrderedGroup {
  /** A positive integer. Exhaustion holds the head for explicit resolution. */
  readonly maxDeliveries: number;
}

export interface OrderedSubscription<T> extends OrderedGroup {
  /** Local handler limit. Defaults to one. Each valid grant is for a distinct key. */
  readonly concurrency?: number;
  readonly handler: OrderedHandler<T>;
}

export interface BlockedMessage extends OrderedGroup {
  readonly orderingKey: string;
  readonly id: string;
  readonly deliveries: number;
  readonly reason: 'exhausted' | 'decode';
  readonly blockedAt: Date;
  /** Identifies this occurrence, even if this same message blocks again. */
  readonly token: string;
}

export interface BlockedPage {
  readonly items: readonly BlockedMessage[];
  readonly cursor?: string;
}

export interface BlockResolution extends OrderedGroup {
  readonly orderingKey: string;
  readonly token: string;
  readonly action: 'retry' | 'skip';
}

/** Only the oldest unresolved message of each (topic, group, ordering key) is eligible. */
export abstract class OrderedQueue extends Port('OrderedQueue') {
  /** Returns the durable generation. A new group receives future publishes only. */
  abstract registerGroup(
    topic: string,
    options: OrderedRegistration,
  ): Promise<string>;
  /** Only an empty group with this generation can be removed. */
  abstract removeGroup(
    topic: string,
    options: OrderedGroup & { readonly generation: string },
  ): Promise<void>;
  abstract publish(
    topic: string,
    payload: unknown,
    options: { readonly orderingKey: string },
  ): Promise<string>;
  abstract subscribe<T>(
    topic: string,
    options: OrderedSubscription<T>,
  ): Promise<void>;
  abstract unsubscribe(topic: string, options: OrderedGroup): Promise<void>;
  abstract blocked(
    topic: string,
    options: OrderedGroup & { readonly cursor?: string },
  ): Promise<BlockedPage>;
  /** Retry the same head with a new budget or explicitly advance past it for this group. */
  abstract resolve(topic: string, options: BlockResolution): Promise<void>;
}

/** `undefined` acknowledges. An invalid result must be handled like a thrown error. */
export function orderedRetryDelay(
  result: OrderedResult,
  deliveries: number,
): number | undefined {
  if (result === undefined || result === 'ack') return undefined;
  if (result === 'retry') return Math.min(30_000, 1000 * 2 ** (deliveries - 1));
  if (
    typeof result === 'object' &&
    result !== null &&
    Number.isFinite(result.retryInMs) &&
    result.retryInMs >= 0 &&
    result.retryInMs <= 2_147_483_647 &&
    !('payload' in result)
  ) {
    return Math.ceil(result.retryInMs);
  }
  throw OrderedQueueError.InvalidInput('Invalid ordered handler result');
}
