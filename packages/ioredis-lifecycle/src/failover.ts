import type { Redis } from 'ioredis';

/** The least time between two reconnects of one client for `READONLY`, so a wrong address does not become a reconnect loop. */
const RECONNECT_MS = 5000;

/** How often the lifecycle asks Redis for its role. */
const CHECK_MS = 30_000;

/**
 * The refusal of a write by a replica. Redis 6.2 puts a script's refusal inside another message.
 * The text is matched in full there, because an error message can quote a caller's arguments.
 */
const READ_ONLY = /^READONLY |-READONLY You can't write/;

/** The listeners of each client that {@link readOnlyReconnect} set up. A caller's own `reconnectOnError` leaves a client out. */
const followers = new WeakMap<Redis, Set<() => void>>();

/** The ioredis `reconnectOnError` values used here: `2` reconnects and sends the command again. */
type ReconnectOnError = (error: Error) => false | 2;

/**
 * Makes a client look for the primary again when a write fails with `READONLY`.
 * After a failover, the old primary can keep a connection open as a replica, and every write on it fails until it closes.
 * Redis did not run a command it refused, so sending it again is safe. A second refusal within {@link RECONNECT_MS} reaches the caller.
 */
export function readOnlyReconnect(): {
  readonly reconnectOnError: ReconnectOnError;
  follow(client: Redis): void;
} {
  const listeners = new Set<() => void>();
  let reconnectedAt = Number.NEGATIVE_INFINITY;
  let closing = false;
  let follower: Redis | undefined;
  const reconnectOnError: ReconnectOnError = (error) => {
    if (!READ_ONLY.test(error.message)) return false;
    // The other commands in flight on the connection this is already leaving go along.
    if (closing) return 2;
    const now = performance.now();
    if (now - reconnectedAt < RECONNECT_MS) return false;
    reconnectedAt = now;
    closing = true;
    // ioredis adds a close listener for each refused command. This socket is about to close, so the warning would be false.
    follower?.stream?.setMaxListeners(0);
    for (const listener of listeners) listener();
    return 2;
  };
  return {
    reconnectOnError,
    follow(client) {
      follower = client;
      followers.set(client, listeners);
      client.on('close', () => {
        closing = false;
      });
    },
  };
}

/** Calls `listener` each time `client` reconnects for a `READONLY` reply. */
export function onReadOnly(client: Redis, listener: () => void): void {
  followers.get(client)?.add(listener);
}

export interface FailoverWatchOptions {
  /** The client that asks for the role. Every client of an adapter shares one address, so it speaks for all of them. */
  readonly client: Redis;
  /** The adapter's other open clients. */
  readonly others: () => Iterable<Redis>;
  /** The client's server is now a replica, and the client reconnects. */
  readonly onReplica: () => void;
  /** The client is on a new primary, and `clients` reconnect to follow it. */
  readonly onMoved: (clients: readonly Redis[]) => void;
}

/**
 * Finds a failover that no command reports. `PUBLISH`, `SUBSCRIBE`, and reads all succeed on an old primary that is now a replica.
 * It asks for the role every {@link CHECK_MS} and after each reconnect. A server that was never a primary is left alone.
 * Returns a function that ends the watch. Does nothing for a client with its own `reconnectOnError`.
 */
export function watchFailover(options: FailoverWatchOptions): () => void {
  const { client } = options;
  if (!followers.has(client)) return () => {};
  let stopped = false;
  /** The `run_id` of the last primary seen. */
  let primary: string | undefined;
  let sawPrimary = false;
  let demoted = false;
  let reconnected = false;
  let checking = false;

  async function check(mayReconnect: boolean): Promise<void> {
    if (stopped || client.status !== 'ready') return;
    let info: string;
    try {
      info = await client.info();
    } catch {
      // The connection failed, which ioredis reports and repairs, or the user may not run INFO.
      return;
    }
    if (stopped) return;
    const role = field(info, 'role');
    if (role === 'slave') {
      if (!sawPrimary) return;
      demoted = true;
      // Only the timer reconnects from here. A reconnect that finds a replica again waits for the next check.
      if (!mayReconnect || client.status !== 'ready') return;
      options.onReplica();
      client.disconnect(true);
      return;
    }
    if (role !== 'master') return;
    const id = field(info, 'run_id');
    const moved = sawPrimary && reconnected && (demoted || id !== primary);
    primary = id;
    sawPrimary = true;
    demoted = false;
    reconnected = false;
    if (!moved) return;
    const left = [...options.others()].filter(
      (other) => other.status === 'ready' && followers.has(other),
    );
    if (left.length === 0) return;
    options.onMoved(left);
    for (const other of left) other.disconnect(true);
  }

  onReadOnly(client, () => {
    demoted = true;
  });
  // The listener stays on the client, like the lifecycle's `end` listener. Once stopped, it does nothing.
  client.on('ready', () => {
    reconnected = true;
    void check(false);
  });
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    void check(true).finally(() => {
      checking = false;
    });
  }, CHECK_MS);
  // The connections keep a process alive. This timer alone does not.
  timer.unref();
  void check(false);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Reads one field of an `INFO` reply, such as `role:master`. */
function field(info: string, name: string): string | undefined {
  return new RegExp(`^${name}:(.*?)\\r?$`, 'm').exec(info)?.[1];
}
