import {
  Broadcast,
  type BroadcastHandler,
  type Channel,
} from '@hexok/broadcast';
import {
  LifecycleError,
  type LifecycleState,
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
} from '@hexok/ioredis-lifecycle';
import { Adapter } from 'hexok';
import type { Redis } from 'ioredis';
import { decodeJson, encodeJson } from './codec.js';

export interface RedisBroadcastConfig {
  readonly redis: RedisConnection;
  readonly channelPrefix?: string;
  readonly encode?: (payload: unknown) => string;
  readonly decode?: (raw: string) => unknown;
  readonly logger?: LogSink;
  /**
   * The total time `stop()` may take. Default 1000.
   * Pub/sub holds no state to drain, so stop only needs time for `QUIT`.
   */
  readonly stopTimeoutMs?: number;
  /** Rejects `start()` with `StartTimeout` when Redis is not ready in time. Unset, `start()` waits for Redis. */
  readonly startTimeoutMs?: number;
}

const ADAPTER = 'broadcast';

interface Clients extends Record<string, Redis> {
  publisher: Redis;
}

/** The subscriber connection, opened by the first `subscribe()` after `start()`. */
interface Subscriber {
  readonly client: Redis;
  /** Settles once the connection is ready. See {@link whenReady}. */
  readonly ready: Promise<void>;
}

interface Listening {
  readonly handlers: Set<BroadcastHandler<unknown>>;
  /** The channel's one `SUBSCRIBE`. A later `subscribe` to the channel awaits it. */
  readonly subscribed: Promise<void>;
}

/** The default logger. A failure is never silent. Pass a logger to send it elsewhere. */
const consoleSink: LogSink = {
  debug() {},
  info() {},
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
};

export class RedisBroadcast extends Adapter(Broadcast) {
  readonly #redis: RedisConnection;
  readonly #channelPrefix: string;
  readonly #encode: (payload: unknown) => string;
  readonly #decode: (raw: string) => unknown;
  readonly #logger: LogSink;
  readonly #lifecycle: RedisLifecycle<Clients>;
  readonly #channels = new Map<string, Listening>();
  #subscriber: Subscriber | undefined;

  constructor(config: RedisBroadcastConfig) {
    super();
    this.#redis = config.redis;
    this.#channelPrefix = config.channelPrefix ?? 'hexok:broadcast:';
    this.#encode = config.encode ?? encodeJson;
    this.#decode = config.decode ?? decodeJson;
    this.#logger = config.logger ?? consoleSink;
    this.#lifecycle = new RedisLifecycle({
      adapter: ADAPTER,
      stopTimeoutMs: config.stopTimeoutMs ?? 1000,
      startTimeoutMs: config.startTimeoutMs,
      logger: this.#logger,
    });
  }

  /** `ready` from `start()` until `stop()`, even while Redis is down. Gate traffic on it, not Redis health. */
  get state(): LifecycleState {
    return this.#lifecycle.state;
  }

  override start(): Promise<void> {
    return this.#lifecycle.start(() => ({ publisher: openRedis(this.#redis) }));
  }

  async publish<Name extends string, T>(
    channel: Channel<Name, T>,
    payload: T,
  ): Promise<void> {
    // Encoding inside the command lets a state error win, and a failed encode never sends PUBLISH.
    await this.#lifecycle.run('publish', ({ publisher }) =>
      publisher.publish(this.#wire(channel.name), this.#encode(payload)),
    );
  }

  async subscribe<Name extends string, T>(
    channel: Channel<Name, T>,
    handler: BroadcastHandler<T, Name>,
  ): Promise<void> {
    const listening =
      this.#channels.get(channel.name) ?? this.#listen(channel.name);
    listening.handlers.add(handler as BroadcastHandler<unknown>);
    await listening.subscribed;
  }

  async unsubscribe<Name extends string, T>(
    channel: Channel<Name, T>,
    handler: BroadcastHandler<T, Name>,
  ): Promise<void> {
    const listening = this.#channels.get(channel.name);
    if (!listening) return;
    listening.handlers.delete(handler as BroadcastHandler<unknown>);
    if (listening.handlers.size > 0) return;
    this.#channels.delete(channel.name);
    try {
      // run() sends UNSUBSCRIBE synchronously, so it follows any SUBSCRIBE already sent for the channel.
      await this.#lifecycle.run('unsubscribe', async () => {
        // A channel is listed only after its subscribe opened the subscriber, unless that subscribe failed on state.
        const subscriber = this.#subscriber;
        if (subscriber === undefined) return;
        await whenReady(subscriber, () =>
          subscriber.client.unsubscribe(this.#wire(channel.name)),
        );
      });
    } catch (error) {
      // The handler is already removed. A lifecycle error means stop() is closing the connection, which ends the subscription, or the SUBSCRIBE never ran.
      if (!LifecycleError.is(error)) throw error;
    }
  }

  /** Sends no `UNSUBSCRIBE`. `QUIT` ends the subscriptions, and a dead Redis would never answer it. */
  override stop(): Promise<void> {
    this.#channels.clear();
    // stop() closes the connection. The next start() opens a new one on the first subscribe().
    this.#subscriber = undefined;
    return this.#lifecycle.stop();
  }

  #listen(name: string): Listening {
    const handlers = new Set<BroadcastHandler<unknown>>();
    const subscribed = this.#lifecycle
      .run('subscribe', async () => {
        const subscriber = this.#openSubscriber();
        await whenReady(subscriber, () =>
          subscriber.client.subscribe(this.#wire(name)),
        );
      })
      .then(
        () => undefined,
        (error: unknown) => {
          // An unsubscribe and a new subscribe may have replaced this entry. Keep theirs.
          if (this.#channels.get(name)?.handlers === handlers) {
            this.#channels.delete(name);
          }
          throw error;
        },
      );
    const listening = { handlers, subscribed };
    this.#channels.set(name, listening);
    return listening;
  }

  /** Returns the subscriber, opening it on the first call after `start()`. Throws a state error unless ready. */
  #openSubscriber(): Subscriber {
    if (this.#subscriber !== undefined) return this.#subscriber;
    const client = this.#lifecycle.attach({
      operation: 'subscribe',
      connection: 'subscriber',
      open: () => openRedis(this.#redis),
    });
    client.on('message', (wire: string, raw: string) => {
      void this.#deliver(wire, raw);
    });
    // `start()` connects a lazyConnect client. This one opens after start, so it connects here.
    if (client.status === 'wait') client.connect().catch(() => {});
    const ready = untilReady(client);
    // A subscribe that awaits `ready` gets the rejection. This keeps one with no waiter from going unhandled.
    ready.catch(() => {});
    this.#subscriber = { client, ready };
    return this.#subscriber;
  }

  async #deliver(wire: string, raw: string): Promise<void> {
    const channel = wire.startsWith(this.#channelPrefix)
      ? wire.slice(this.#channelPrefix.length)
      : wire;
    // A decode or handler failure is not a connection failure, so it carries no `connection`.
    const fields = { adapter: ADAPTER, channel };
    let payload: unknown;
    try {
      payload = this.#decode(raw);
    } catch (error) {
      this.#logger.error(
        error instanceof Error ? error : new Error('broadcast: decode failed'),
        fields,
      );
      return;
    }
    const handlers = [...(this.#channels.get(channel)?.handlers ?? [])];
    for (const handler of handlers) {
      try {
        await Promise.resolve(handler({ channel, payload }));
      } catch (error) {
        this.#logger.error(
          error instanceof Error
            ? error
            : new Error('broadcast: handler failed'),
          fields,
        );
      }
    }
  }

  #wire(channel: string): string {
    return `${this.#channelPrefix}${channel}`;
  }
}

/**
 * Sends `command` at once when the subscriber is ready, and otherwise once it is.
 * Commands reach Redis in call order either way, and none waits in the offline queue, so `enableOfflineQueue: false` works.
 */
function whenReady<T>(
  subscriber: Subscriber,
  command: () => Promise<T>,
): Promise<T> {
  return subscriber.client.status === 'ready'
    ? command()
    : subscriber.ready.then(command);
}

/** Resolves when `client` is ready. Rejects with `EndedBeforeReady` if it ends first, such as when `retryStrategy` gives up or `stop()` closes it. */
function untilReady(client: Redis): Promise<void> {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onReady = () => {
      client.off('end', onEnd);
      resolve();
    };
    const onEnd = () => {
      client.off('ready', onReady);
      reject(
        LifecycleError.EndedBeforeReady(
          `${ADAPTER}: the subscriber connection ended before it was ready. Check the redis options and retryStrategy, then call stop() and start() again.`,
        ),
      );
    };
    client.once('ready', onReady);
    client.once('end', onEnd);
  });
}
