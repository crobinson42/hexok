import {
  type LifecycleState,
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
} from '@hexok/ioredis-lifecycle';
import {
  MaintenanceError,
  type MaintenanceNotice,
  type MaintenanceState,
  MaintenanceSwitch,
  parseMaintenanceNotice,
} from '@hexok/maintenance';
import { Adapter } from 'hexok';
import type { Redis } from 'ioredis';

export interface RedisMaintenanceSwitchConfig {
  readonly redis: RedisConnection;
  /** The one key that holds the state. Applications that share a Redis need a key each, or one switch turns them all off. Default `hexok:maintenance`. */
  readonly key?: string;
  /** How long a command may take before the call rejects with `Unavailable`. Default 1000. */
  readonly commandTimeoutMs?: number;
  /** Rejects `start()` when Redis is not ready in time. Default 10000. */
  readonly startTimeoutMs?: number;
  /** The total time `stop()` may take. Default 1000. */
  readonly stopTimeoutMs?: number;
  /** Receives connection events. */
  readonly logger?: LogSink;
}

type Clients = { readonly commands: Redis };

/** Keeps the state in one Redis key with no expiry. The key is absent while maintenance is off. */
export class RedisMaintenanceSwitch extends Adapter(MaintenanceSwitch) {
  readonly #redis: RedisConnection;
  readonly #key: string;
  readonly #commandTimeoutMs: number;
  readonly #lifecycle: RedisLifecycle<Clients>;

  constructor(config: RedisMaintenanceSwitchConfig) {
    super();
    this.#redis = config.redis;
    this.#key = config.key ?? 'hexok:maintenance';
    this.#commandTimeoutMs = config.commandTimeoutMs ?? 1000;
    if (
      !Number.isSafeInteger(this.#commandTimeoutMs) ||
      this.#commandTimeoutMs < 1
    ) {
      throw new RangeError(
        'maintenance: commandTimeoutMs must be a positive integer',
      );
    }
    this.#lifecycle = new RedisLifecycle({
      adapter: 'maintenance',
      stopTimeoutMs: config.stopTimeoutMs ?? 1000,
      startTimeoutMs: config.startTimeoutMs ?? 10_000,
      logger: config.logger,
    });
  }

  /** `ready` from `start()` until `stop()`, even while Redis is down. */
  get state(): LifecycleState {
    return this.#lifecycle.state;
  }

  override start(): Promise<void> {
    return this.#lifecycle.start(() => ({
      commands: openRedis(this.#redis, {
        maxRetriesPerRequest: 1,
        commandTimeout: this.#commandTimeoutMs,
      }),
    }));
  }

  override stop(): Promise<void> {
    return this.#lifecycle.stop();
  }

  async read(): Promise<MaintenanceState> {
    return stateOf(await this.#run('read', (redis) => redis.get(this.#key)));
  }

  async turnOn(notice: MaintenanceNotice = {}): Promise<void> {
    const value = JSON.stringify(parseMaintenanceNotice(notice));
    await this.#run('turnOn', (redis) => redis.set(this.#key, value));
  }

  async turnOff(): Promise<void> {
    await this.#run('turnOff', (redis) => redis.del(this.#key));
  }

  async #run<T>(
    operation: string,
    command: (redis: Redis) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.#lifecycle.run(operation, ({ commands }) =>
        command(commands),
      );
    } catch (cause) {
      throw Object.defineProperty(MaintenanceError.Unavailable(), 'cause', {
        value: cause,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
  }
}

/**
 * Any value means on. Someone who sets the key by hand in an emergency wants maintenance, so text that is not a notice reads as on
 * with no notice.
 */
function stateOf(value: string | null): MaintenanceState {
  if (value === null) return { active: false };
  try {
    return { active: true, notice: parseMaintenanceNotice(JSON.parse(value)) };
  } catch {
    return { active: true, notice: {} };
  }
}
