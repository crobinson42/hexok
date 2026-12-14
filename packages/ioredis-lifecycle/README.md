# @hexok/ioredis-lifecycle

Connection lifecycle for hexok Redis adapters built on ioredis. Redis adapters import it, including one an application writes for itself. Code that only uses a hexok Redis adapter does not: each adapter re-exports `LifecycleError`, so an app imports it from the adapter it uses. It holds no queue, broadcast, or schedule logic.

`ioredis` 6 is a peer dependency, because the lifecycle works on the adapter's own clients. Install with `npm i @hexok/ioredis-lifecycle ioredis`. Connections negotiate RESP3 and keep v5 reply shapes.

## Guarantees

- `openRedis` throws a `TypeError` with code `ERR_INVALID_URL` for a URL that does not parse. The error does not hold the URL, so it does not hold the password.
- Every client has an `error` listener from the moment it opens. Errors go to the `LogSink` with `{ adapter, connection }`. ioredis does not print "Unhandled error event".
- Outside `stop()` cleanup, a guarded command runs only while the state is `ready`. Otherwise it rejects with `NotStarted`, `Starting`, or `Stopped`, and it does not run. During cleanup, `context.run` works while the state is `stopping`.
- A client that ends after `start()` is logged at `error`.
- Clients opened with `openRedis` follow the primary after a failover, even when the old primary stays up as a replica and keeps their connections open. Each reconnect is logged at `warn`. See [After a failover](#after-a-failover).
- `stop()` resolves within `stopTimeoutMs` while Redis refuses connections, stops answering, or the client is reconnecting.
- A guarded command still pending when `stop()` stops waiting rejects with `StoppedBeforeReply`. It does not hang.
- `stop()` clears every timer it made. It removes the `ready` listeners of a start and every `abort` listener it added. Each client keeps its `error` listener, which still logs, and its `end` and failover listeners, which do nothing once the lifecycle stops.
- A settled guarded command leaves nothing behind. Its listeners belong to that call and are removed when it settles.
- `start()` works again after `stop()` or after a failed start. It opens new clients.

## Lifecycle

The states are `idle`, `starting`, `ready`, `stopping`, and `stopped`. A failed start returns to `idle`. Read `lifecycle.state` to add it to logs.

`state` is `ready` from `start()` until `stop()`, even while Redis is down. It says whether the adapter accepts calls, not whether Redis answers. Use it to gate traffic during startup and shutdown, not as a Redis health check.

`start(open, onReady?)` calls `open` to make the clients, then waits until each one is `ready`. It connects a client made with `lazyConnect`. A `start()` during a pending start joins it, and its `open` is not called. A `start()` while ready resolves at once. `onReady` runs once, when the state becomes `ready` and before `start()` resolves. Set adapter timers there, so two `start()` calls cannot set them twice. If `onReady` throws, the start fails.

`start()` rejects with:

- `EndedBeforeReady` when a client ends, such as when `retryStrategy` gives up.
- `StartTimeout` after `startTimeoutMs`.
- `Stopped` when `stop()` is called first, or when `stop()` has not finished.

After a failed start, every client is disconnected and a later `start()` begins clean.

`run(operation, command, options?)` runs `command` with the clients and returns its result. `operation` is the adapter method name, such as `publish`. It appears in error messages. The command's own error is the rejection. Its command arguments are redacted, as described in [Command arguments](#command-arguments). Pass `{ signal }` to end a command early with `signal.reason`, such as a blocking read on a client you are about to `detach()`. `assertReady(operation)` throws the same state errors synchronously, for a synchronous method.

`attach({ operation, connection, open, fields? })` opens one more client while ready, such as a blocking connection per subscription. Its errors are logged with `{ adapter, connection, ...fields }`, and `stop()` closes it. `detach(client)` disconnects it now without `QUIT`.

`stop(cleanup?)` does these steps in order, within one budget of `stopTimeoutMs`:

1. The state becomes `stopping`. New `run()` calls reject with `Stopped`. A pending `start()` rejects with `Stopped`.
2. When the lifecycle was ready, `cleanup` runs while in-flight commands finish. Cleanup runs commands with `context.run`, which works during stop. `context.signal` aborts when stop stops waiting.
3. Guarded commands still pending reject with `StoppedBeforeReply`.
4. Each ready client gets `QUIT` within the time left. A client that is not ready, or whose `QUIT` does not settle, is disconnected.
5. The state becomes `stopped`.

Cleanup runs before pending commands are rejected, because cleanup usually needs Redis, to release a lock or remove a consumer. In-flight commands get the same time to finish, so a healthy Redis answers them and their outcome is known. Cleanup does not run when `stop()` cancels a pending start. A `stop()` during a pending stop joins it, and its `cleanup` is not called. An error from `cleanup` is logged, and stop goes on.

### Errors

Every error is a `LifecycleError`, a hexok `Errors` catalog. Match on `code`. An error's `name` is `ioredis-lifecycle.<Code>`, such as `ioredis-lifecycle.StoppedBeforeReply`.

```ts
import { LifecycleError } from '@hexok/ioredis-lifecycle';

if (LifecycleError.is(error) && error.code === 'StoppedBeforeReply') {
  // Redis may or may not have run the command.
}
```

| Code | When |
| --- | --- |
| `NotStarted` | A command before `start()`, or after a failed start. |
| `Starting` | A command while `start()` is pending. |
| `Stopped` | A command during or after `stop()`. A `start()` that `stop()` cancelled. |
| `StoppedBeforeReply` | `stop()` stopped waiting before Redis replied. Redis may or may not have run the command. |
| `StartTimeout` | A client was not ready within `startTimeoutMs`. |
| `EndedBeforeReady` | A client ended before it was ready. |

Each message starts with the adapter name and says the fix, such as `queue: start() has not finished. Await start() before publish().`

`NotStarted`, `Starting`, and `Stopped` mean the call came at the wrong time. Fix the call order. Do not retry them. `StoppedBeforeReply` means Redis may or may not have run the command. The adapter is stopping, so do not retry on it. `StartTimeout` and `EndedBeforeReady` reject `start()` and close every connection. Call `start()` again, or exit and let the orchestrator restart the process.

`LifecycleError.is` uses `instanceof`, so it matches only errors from the same copy of this package. Code that may see errors from several adapter versions should match on `error.code`.

### Command arguments

ioredis puts a command's arguments on `error.command.args`. They can hold a payload or, from a rejected login, the Redis password. When Redis does not know a command, such as one disabled with `rename-command`, its message can quote them too.

The lifecycle redacts them in every error that `run()` and `context.run` reject with, and in every error it logs:

- Each item of `error.command.args` becomes `[REDACTED]`. `error.command.name` stays.
- The quoted arguments are cut from `message` and `stack`.
- The errors in `previousErrors` of a failed `MULTI` are redacted too.

It is the same error object, so its class, `code`, and stack frames stay. An error without an ioredis `command` is not changed. An error from a command the adapter runs outside `run()` is not redacted, unless the lifecycle logs it.

`run()` does not look inside a resolved value. A pipeline's `exec()` resolves with `[error, result]` pairs, and those errors hold arguments. Check the pairs inside the callback. An error thrown there rejects `run()` and is redacted:

```ts
await lifecycle.run('save', async ({ main }) => {
  const replies = await main.pipeline().set(key, value).exec();
  for (const [error] of replies ?? []) if (error) throw error;
});
```

In a `MULTI`, an error for one command in a resolved `exec()` has no `command`. Use the same pattern there.

### Logs

The lifecycle logs these through the `LogSink`. `fields` are the ones passed to `attach`.

| Event | Level | Fields |
| --- | --- | --- |
| A client emits `error`, such as a failed connection attempt | `error` | `adapter`, `connection`, `fields` |
| A client ends after `start()` | `error` | `adapter`, `connection`, `fields` |
| Redis refuses a write with `READONLY`, and the client reconnects | `warn` | `adapter`, `connection`, `fields` |
| The server became a replica, and the client reconnects | `warn` | `adapter`, `connection`, `fields` |
| The primary changed, and another client reconnects to follow it | `warn` | `adapter`, `connection`, `fields` |
| `QUIT` fails during `stop()` | `error` | `adapter`, `connection`, `fields` |
| `cleanup` throws during `stop()` | `error` | `adapter` |

Adapters follow four rules in their own logs:

- An adapter logs a `StoppedBeforeReply` from its own background commands at `warn`. It does not log `NotStarted`, `Starting`, or `Stopped` from background work. Errors returned to the caller are not logged by the adapter.
- A log of a `LifecycleError` carries its `code` as a field, such as `{ adapter, connection, code: 'StoppedBeforeReply' }`, so log queries filter on it without parsing messages.
- The `connection` field is present only on a connection error or a failed Redis command. A handler, job, or decode failure is user-code or data failure and carries no `connection`.
- Every adapter log carries `adapter`. Then `connection`, by the rule above, and the adapter's subject field: `topic` and `group` for the queue, `channel` for broadcast, and `job` for schedule.

## When Redis is down

- During `start()`, ioredis retries with its `retryStrategy`, and each failed attempt is logged. Without `startTimeoutMs`, `start()` waits until Redis returns. An app that boots before Redis then waits for it.
- If `retryStrategy` gives up after `start()`, the connection ends and is logged at `error`. `state` stays `ready` and commands fail until `stop()` and `start()`. The default `retryStrategy` never gives up.
- During an outage, ioredis holds commands in its offline queue. `openRedis` sets `maxRetriesPerRequest: null`, so they wait for Redis instead of failing after 20 attempts.
- A network can drop a connection without closing it. `openRedis` sets `socketTimeout` to 30 seconds. When Redis sends nothing for that long while a command waits, ioredis closes the socket, logs the error, reconnects, and sends the unanswered commands again. Without it, Linux can hold such a socket for about 15 minutes. `commandTimeout` does not help, because it rejects the command and keeps the socket.
- `disconnect()` ends a reconnecting client and rejects its offline-queued commands. The guard still rejects commands that remain pending when `stop()` stops waiting with `StoppedBeforeReply`.
- A Redis that accepts connections and does not answer never replies to `QUIT`. The `QUIT` gets only the time left, and then the client is disconnected.
- After `stop()` resolves, ioredis can hold a half-closed socket to an unanswering Redis for `disconnectTimeout`. That is 2 seconds by default. Set `disconnectTimeout` in the redis options to let the process exit sooner.

### After a failover

A failover can turn the old primary into a read-only replica that still answers on the same connection. Writes then fail with `READONLY`. Reads return old data, and `PUBLISH` and `SUBSCRIBE` succeed on a server that nobody else uses. ioredis does not reconnect by itself, because the connection works. Two defaults cover it, for clients opened with `openRedis`:

- **A refused write.** The client reconnects and sends the write again. Redis did not run it, so it cannot run twice. This happens at most once in 5 seconds for each client. A write refused again within that time rejects with the `READONLY` error, so an address that still leads to a replica gives a clear error and not a reconnect loop.
- **A role check.** Every 30 seconds, and after each reconnect, the lifecycle sends `INFO` on the first client that `open` returned. If its server was a primary and is now a replica, that client reconnects. Once it reaches a different primary, every other client of the lifecycle reconnects too.

A reconnect uses the address in the options, so the address must lead to the new primary, as a DNS name or a proxy does. With ioredis Sentinel options, each reconnect asks Sentinel for the primary. A lifecycle that started on a replica stays there until a write is refused.

Pass your own `reconnectOnError` to turn both off for that client. `null` restores the ioredis default. Without `INFO` permission there is no role check, and a refused write still reconnects.

A `MULTI` that a replica refuses rejects, and no part of it runs.

## Configuration

`new RedisLifecycle(options)` takes:

| Option | Default | Why |
| --- | --- | --- |
| `adapter` | required | Prefixes every error message and is the `adapter` log field. |
| `stopTimeoutMs` | required | Each adapter knows how long its cleanup needs, such as waiting for handlers. The adapter sets and documents its default. |
| `startTimeoutMs` | unset | See below. |
| `logger` | the console, `warn` and `error` only | A structural `LogSink`. `@hexok/logger` and `console` fit it. Pass a `NoopLogger` from `@hexok/logger` to print nothing. |

Unset, `start()` waits for Redis, which suits compose-style boot. Set it under an orchestrator such as Kubernetes, so the process exits and is restarted.

An invalid `stopTimeoutMs` or `startTimeoutMs` throws a `RangeError` that starts with the adapter name.

`openRedis(redis, overrides?)` takes a `RedisConnection` and sets `maxRetriesPerRequest: null`, `socketTimeout: 30_000`, and a `reconnectOnError` for [failovers](#after-a-failover). A `RedisConnection` is a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest. Options you pass win over those three. `overrides` win over everything. An adapter uses them for a setting one client needs, such as the timeouts of a blocking connection.

`sleep(ms, signal?)` resolves after `ms` or as soon as `signal` aborts. Use it for backoff. It never rejects and leaves no timer or listener.

## Writing an adapter

The adapter owns one `RedisLifecycle`. `start`, every command, and `stop` go through it.

```ts
import {
  LifecycleError,
  type LogSink,
  openRedis,
  RedisLifecycle,
  type RedisConnection,
} from '@hexok/ioredis-lifecycle';
import type { Redis } from 'ioredis';

export interface RedisLockConfig {
  readonly redis: RedisConnection;
  /** Default 5000. */
  readonly stopTimeoutMs?: number;
  readonly logger?: LogSink;
}

export class RedisLock {
  readonly #redis: RedisConnection;
  readonly #logger: LogSink;
  readonly #lifecycle: RedisLifecycle<{ commands: Redis }>;
  readonly #held = new Set<string>();
  #renew: ReturnType<typeof setInterval> | undefined;

  constructor(config: RedisLockConfig) {
    this.#redis = config.redis;
    this.#logger = config.logger ?? console;
    this.#lifecycle = new RedisLifecycle({
      adapter: 'lock',
      stopTimeoutMs: config.stopTimeoutMs ?? 5000,
      logger: this.#logger,
    });
  }

  start(): Promise<void> {
    return this.#lifecycle.start(
      () => ({ commands: openRedis(this.#redis) }),
      () => {
        this.#renew = setInterval(() => void this.#renewAll(), 10_000);
      },
    );
  }

  async acquire(key: string): Promise<boolean> {
    const set = await this.#lifecycle.run('acquire', ({ commands }) =>
      commands.set(key, 'me', 'PX', 30_000, 'NX'),
    );
    if (set === 'OK') this.#held.add(key);
    return set === 'OK';
  }

  stop(): Promise<void> {
    return this.#lifecycle.stop(async ({ run }) => {
      clearInterval(this.#renew);
      this.#renew = undefined;
      // `run` from the context works during stop. `this.#lifecycle.run` rejects with `Stopped`.
      await Promise.all(
        [...this.#held].map((key) =>
          run('release', ({ commands }) => commands.del(key)),
        ),
      );
      this.#held.clear();
    });
  }

  async #renewAll(): Promise<void> {
    for (const key of this.#held) {
      try {
        await this.#lifecycle.run('renew', ({ commands }) =>
          commands.pexpire(key, 30_000),
        );
      } catch (error) {
        this.#logRenewFailure(error, key);
      }
    }
  }

  /** Background work: a stop in progress is a `warn`, a call at the wrong time is not logged. */
  #logRenewFailure(error: unknown, key: string): void {
    if (LifecycleError.is(error)) {
      if (error.code === 'StoppedBeforeReply') {
        this.#logger.warn(error.message, {
          adapter: 'lock',
          connection: 'commands',
          code: error.code,
          key,
        });
      }
      return;
    }
    this.#logger.error(
      error instanceof Error ? error : new Error('lock: renew failed'),
      { adapter: 'lock', connection: 'commands', key },
    );
  }
}
```

A client per subscription goes through `attach`, and its reads take a signal so `detach` can end them:

```ts
const abort = new AbortController();
const blocking = this.#lifecycle.attach({
  operation: 'subscribe',
  connection: 'blocking',
  open: () =>
    openRedis(this.#redis, {
      commandTimeout: undefined,
      blockingTimeout: undefined,
      socketTimeout: blockMs + 10_000,
    }),
  fields: { topic },
});
const rows = await this.#lifecycle.run(
  'subscribe',
  () => blocking.xreadgroup('GROUP', group, consumer, 'BLOCK', blockMs, 'STREAMS', key, '>'),
  { signal: abort.signal },
);

// On unsubscribe:
abort.abort(new Error('unsubscribed'));
this.#lifecycle.detach(blocking);
```

Give a blocking connection its own timeouts. The caller's do not allow for `BLOCK`, and neither does the default `socketTimeout` when the block is 30 seconds or longer:

- `commandTimeout` runs from the first send. After a reconnect, ioredis sends the read again and Redis starts the block again, but the timer does not restart. A healthy reconnect can then reject the read with `Command timed out`.
- `blockingTimeout` resolves the read with `null`, the same as a block that ended with no entries. It logs nothing and keeps the socket.
- `socketTimeout` closes a socket that sent nothing in that time. The lifecycle logs the error, and ioredis reconnects and sends the read again. Set it above the block.
