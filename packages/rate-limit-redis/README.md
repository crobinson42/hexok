# @hexok/rate-limit-redis

Redis token bucket for `@hexok/rate-limit`. Install with `npm i @hexok/rate-limit-redis`. Depends on `ioredis` 6. Connections negotiate RESP3 and keep v5 reply shapes. The adapter name in errors and logs is `rate-limit`.

The adapter class is closed. Its fields and helpers are private. Wrap it in your own adapter of the port when you need extra logic.

```ts
import { RedisRateLimiter } from '@hexok/rate-limit-redis';

const limiter = new RedisRateLimiter({ redis: 'redis://127.0.0.1:6379' });
await limiter.start();

const decision = await limiter.take(`login:${ip}`, {
  rate: 5,
  perMs: 60_000,
  burst: 5,
});

await limiter.stop();
```

The port, the rule, and the decisions are in the [`@hexok/rate-limit` README](https://crobinson42.github.io/hexok/packages/rate-limit/).

## Options

| Option | Default | Does |
| --- | --- | --- |
| `redis` | required | A URL, or `{ url, options }`, or an ioredis options object. |
| `keyPrefix` | `hexok:rate-limit:` | Put before the key as it is. No separator is added. |
| `commandTimeoutMs` | `1000` | How long a call may wait for Redis before it rejects with `Unavailable`. |
| `logger` | the console, `warn` and `error` only | A `LogSink`, such as `@hexok/logger` or `console`. |
| `startTimeoutMs` | unset | Rejects `start()` when Redis is not ready in time. |
| `stopTimeoutMs` | `5000` | The total time `stop()` may take. |

## How it stores a key

Each key is one string under `keyPrefix`. It holds the time, in epoch milliseconds on the Redis clock, when the key's bucket is full again. Redis expires the key at that time, so an idle key costs nothing. One Lua script reads the key, decides, and writes, so concurrent takes cannot spend the same token. The script reads `TIME` from Redis, so processes with different clocks agree.

A refusal writes nothing.

A key that is missing or expired reads as a full bucket. So does a key that holds another type, or text that is not a number, and the next take overwrites it. An application that moves from its own limiter can reuse the prefix. Its old keys read as full once.

A number above `now + burst × T` is not one this limiter writes for that rule. It comes from another clock, such as a primary that took over after a failover, from a rule with a wider window, or from another writer. It reads as `now + burst × T`: an empty bucket. A take is refused with `retryAfterMs` of one refill interval, and nothing is written, until the key expires or the time catches up to it. The limiter writes every key with an expiry, so its own keys do not stay. A number that another writer set without an expiry stays until `reset(key)`.

## Timeouts

A limiter sits in front of requests, so no call waits long for Redis. Each call has `commandTimeoutMs`. ioredis starts the timer when it sends the command, so the timer also covers a command that waits while the connection is rebuilt. The adapter sets `maxRetriesPerRequest` to 1, so ioredis rejects the commands that wait after a second failed reconnect, and a long outage does not pile them up.

During a Redis outage, each call waits up to `commandTimeoutMs` (default 1000) and then rejects with `RateLimitError.Unavailable`. The original error is its `cause`, with the key left out. Set a lower `commandTimeoutMs` when your application wants an instant refusal.

After `Unavailable`, the spend is unknown: Redis can run a command late, after the call gave up. A caller that retries on `Unavailable` can spend twice. The [port README](https://crobinson42.github.io/hexok/packages/rate-limit/) shows the choice between failing closed and failing open.

Every failure of a call is `Unavailable`, a `LifecycleError` such as `NotStarted` included. `RangeError` for a bad rule is the one exception. It is a bug in the caller, so it is thrown as it is.

`state` is `ready` from `start()` until `stop()`, even while Redis is down. Use it to gate traffic, not as a Redis health check. Connection errors reach the `logger`. A key is never logged.

After a failover, the old primary can stay up as a read-only replica and keep the connection open. When Redis refuses a take with `READONLY`, this adapter reconnects to the address you gave it and sends the take again, so it reaches the new primary. See [What happens in an outage](https://crobinson42.github.io/hexok/outages/).

## ACL

This is the least-privilege user for this adapter. Replace `CHANGE_ME`.

```text
ACL SETUSER hexok-rate-limit on >CHANGE_ME resetchannels ~hexok:rate-limit:* -@all +get +set +del +time +eval +info +client|setinfo
```

The key pattern follows `keyPrefix`. `take` and `peek` are one script, and scripts run with this user's rights. So they need `+eval`, plus the `+get`, `+set`, and `+time` the script sends. `reset` sends `+del`.

- `+info` is the ioredis ready check, on every connection, and the check for a failover every 30 seconds. `+client|setinfo` is the ioredis client tag. ioredis ignores a refused `CLIENT SETINFO`, but `ACL LOG` records each refusal.
- Redis 7.0 rejects `+client|setinfo` in `ACL SETUSER`, because it has no such subcommand. Remove that rule on 7.0.
- `HELLO`, `AUTH`, and `QUIT` need no rule. Redis does not check them against the ACL.
- Add `+select` when the URL names a database, and `+client|setname` when `connectionName` is set.

An integration test runs this line as a real user and fails if `ACL LOG` records a refusal.

## Moving from your own limiter

- Map `count` to `take`, `isFull` to `peek`, and `clear` to `reset`.
- Give each limit a `RateRule`. `{ perMinute: 60, burst: 30 }` is `{ rate: 60, perMs: 60_000, burst: 30 }`.
- Set `keyPrefix` to your old prefix when you want to keep the keys. A key of another type is overwritten once, and starts full.
