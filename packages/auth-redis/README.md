# @hexok/auth-redis

Redis sessions for the `SessionStore` port of `@hexok/auth`. Install with `npm i @hexok/auth @hexok/auth-redis ioredis`. Connections run on `@hexok/ioredis-lifecycle`.

## Use

```ts
import { OpaqueSessionToken, Sessions, sessionConfig } from '@hexok/auth';
import { RedisSessionStore } from '@hexok/auth-redis';
import { z } from 'zod';

const store = new RedisSessionStore({
  redis: env.REDIS_URL,
  identity: z.object({ organizationId: z.string(), userId: z.string() }),
  ...sessionConfig(env),
});
await store.start();

const sessions = new Sessions({ store, token: new OpaqueSessionToken() });
```

`identity` is a Standard Schema of the identity's JSON form. It types the store, so `open` takes that shape and `resolve` returns it. `open` refuses an identity the schema refuses with a `VALIDATION` error. Every read is checked again. Use plain JSON values. A `Date` does not survive the round trip.

Start the store before the first call and stop it on shutdown. `Sessions` does not start or stop it.

## Records

Each session is one hash at `keyPrefix` plus a SHA-256 of the session id. Redis never holds the id a token carries, so read access to Redis does not yield a live credential.

| Field | Value |
| --- | --- |
| `i` | The identity as JSON. |
| `c` | When the session opened, in ms since the epoch. |
| `e` | The absolute end, in ms since the epoch. |
| `v` | The record version, `1`. |

The key's TTL is the idle window, never past the absolute end.

- `open` writes the hash and its TTL in one script. The id is 32 random bytes.
- `resolve` runs one script. A missing key is `ended`. A record past `e` is deleted and is `expired`. Otherwise the TTL becomes the lesser of the idle window and the time left, and the identity is returned.
- `resolve` compares `e` with the app clock, not the Redis clock. A Redis clock that runs ahead expires keys early. That reads as `ended`.
- A record that cannot be read, such as bad JSON, an identity the schema refuses, or a key of another type, is deleted, logged at `warn` with its key, and is `ended`.
- `close` deletes the key.

To debug a session, hash its id with `sessionKey(id, keyPrefix)`, then use `HGETALL`, `PTTL`, and `DEL`. A `PTTL` of `-2` means the key is gone. Redis cannot tell a deleted key from an expired one.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `redis` | required | A Redis URL, ioredis options, or `{ url, options }`, where what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest. The store opens its own client. |
| `identity` | required | The identity's Standard Schema. |
| `idleSeconds`, `absoluteSeconds` | required | Both clocks. `sessionConfig(env)` from `@hexok/auth` reads them. |
| `keyPrefix` | `hexok:session:` | Every key starts with it. |
| `logger` | the console, `warn` and `error` only | A `LogSink`, such as `@hexok/logger` or `console`. |
| `startTimeoutMs` | unset | Rejects `start()` when Redis is not ready in time. |
| `stopTimeoutMs` | `5000` | The total time `stop()` may take. |

`state` is `ready` from `start()` until `stop()`, even while Redis is down. Use it to gate traffic, not as a Redis health check. A call outside that window rejects with a `LifecycleError`, which this package re-exports. A command that Redis rejects passes on the Redis error. Its arguments, such as the identity, are redacted in `command.args` and cut from the message.

A network can drop a connection without closing it. When Redis does not answer a command for 30 seconds, the connection is replaced, the error is logged, and the unanswered commands are sent again. You do not need to set a timeout.

After a failover, the old primary can stay up as a read-only replica and keep the connection open. This adapter reconnects to the address you gave it when Redis refuses a write, or within 30 seconds when nothing writes. Until then, a session opened through the new primary reads as `ended` here. See [What happens in an outage](https://crobinson42.github.io/hexok/outages/).

## ACL

This is the least-privilege user for this adapter. Replace `CHANGE_ME`.

```text
ACL SETUSER hexok-session on >CHANGE_ME resetchannels ~hexok:session:* -@all +hset +hmget +pexpire +del +eval +info +client|setinfo
```

The key pattern follows `keyPrefix`. `open` and `resolve` are scripts, and scripts run with this user's rights. So they need `+eval`, plus the `+hset`, `+hmget`, `+pexpire`, and `+del` they send. `close` sends `+del`.

- `+info` is the ioredis ready check, on every connection, and the check for a failover every 30 seconds. `+client|setinfo` is the ioredis client tag. ioredis ignores a refused `CLIENT SETINFO`, but `ACL LOG` records each refusal.
- Redis 7.0 rejects `+client|setinfo` in `ACL SETUSER`, because it has no such subcommand. Remove that rule on 7.0.
- `HELLO`, `AUTH`, and `QUIT` need no rule. Redis does not check them against the ACL.
- Add `+select` when the URL names a database, and `+client|setname` when `connectionName` is set.

An integration test runs this line as a real user and fails if `ACL LOG` records a refusal.

### AOF and the default user

With AOF on, Redis writes a script that makes more than one write as a `MULTI`/`EXEC` block. When Redis loads the AOF on restart, it checks each `EXEC` against the rules of the `default` user, even when that user is `off`. `open` makes two writes. If `default` lacks the rules, Redis drops every `open` since the last AOF rewrite, and those sessions read as `ended`. Redis logs each dropped block at startup with `NOPERM ACLs rules changed between the moment the transaction was accumulated and the EXEC call`.

Give `default` the rules and keep it off:

```text
user default off ~* &* +@all
```

An `off` user cannot log in, so the rules grant no connection any access.
