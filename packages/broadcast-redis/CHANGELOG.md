# @hexok/broadcast-redis

## 1.2.2

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 1.2.1

### Patch Changes

- [#86](https://github.com/crobinson42/hexok/pull/86) [`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b) Thanks [@crobinson42](https://github.com/crobinson42)! - Recovers after a Redis failover that leaves the connection to the old primary open. Within 30 seconds, the publisher and the subscriber both move to the new primary. Before, they stayed on the old one and lost messages with no error. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
- Updated dependencies [[`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b)]:
  - @hexok/ioredis-lifecycle@1.5.0

## 1.2.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

### Patch Changes

- [#81](https://github.com/crobinson42/hexok/pull/81) [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd) Thanks [@crobinson42](https://github.com/crobinson42)! - A connection that stops answering without closing is replaced after 30 seconds without an answer. It could hang for about 15 minutes on Linux. The default comes from `@hexok/ioredis-lifecycle`, and a `socketTimeout` in the `redis` options wins.
- Updated dependencies [[`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267), [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd)]:
  - @hexok/ioredis-lifecycle@1.4.0

## 1.1.1

### Patch Changes

- [#78](https://github.com/crobinson42/hexok/pull/78) [`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9) Thanks [@crobinson42](https://github.com/crobinson42)! - An invalid Redis URL no longer puts the URL and its password on the error from `start()`. Fixed in `@hexok/ioredis-lifecycle`.
- Updated dependencies [[`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9)]:
  - @hexok/ioredis-lifecycle@1.3.0

## 1.1.0

### Minor Changes

- [#71](https://github.com/crobinson42/hexok/pull/71) [`9c4ccec`](https://github.com/crobinson42/hexok/commit/9c4ccec5c1c972e3b360d9affda560bc6852e7e4) Thanks [@crobinson42](https://github.com/crobinson42)! - The first `subscribe()` after `start()` opens the subscriber connection, so a process that only publishes holds one connection. `start()` opens and waits for the publisher alone, and `startTimeoutMs` covers only the publisher. `SUBSCRIBE` and `UNSUBSCRIBE` wait for the subscriber to be ready and keep call order, so `enableOfflineQueue: false` still works. A subscriber that ends before it is ready rejects `subscribe()` with `EndedBeforeReady`.

- [#71](https://github.com/crobinson42/hexok/pull/71) [`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed) Thanks [@crobinson42](https://github.com/crobinson42)! - `redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.

### Patch Changes

- Updated dependencies [[`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed)]:
  - @hexok/ioredis-lifecycle@1.2.0

## 1.0.4

### Patch Changes

- [#59](https://github.com/crobinson42/hexok/pull/59) [`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47) Thanks [@crobinson42](https://github.com/crobinson42)! - A failed `publish()` no longer exposes the payload in its error. Each item of `command.args` is `[REDACTED]`, and arguments that Redis quotes are cut from the message.
  
  Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
- Updated dependencies [[`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47)]:
  - @hexok/ioredis-lifecycle@1.1.0

## 1.0.3

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

## 1.0.2

### Patch Changes

- [#16](https://github.com/crobinson42/hexok/pull/16) [`8d1ef8d`](https://github.com/crobinson42/hexok/commit/8d1ef8d2b206461a65b27af4f73ce73d0cca27ca) Thanks [@crobinson42](https://github.com/crobinson42)! - The default decode throws `queue: entry is not JSON` or `broadcast: message is not JSON` and does not quote the text. A malformed entry no longer puts the start of its contents into the log.

## 1.0.1

### Patch Changes

- [#12](https://github.com/crobinson42/hexok/pull/12) [`708ed04`](https://github.com/crobinson42/hexok/commit/708ed046a9749a0f5fae8ba50e919426add5850f) Thanks [@crobinson42](https://github.com/crobinson42)! - The README documents a least-privilege Redis ACL line, listing every command the adapter sends, the commands inside its Lua scripts, and the `INFO` and `CLIENT SETINFO` that ioredis sends.

## 1.0.0

### Major Changes

- [`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5) Thanks [@crobinson42](https://github.com/crobinson42)! - Require `ioredis` 6. Connections negotiate RESP3 and keep v5 reply shapes. `@hexok/ioredis-lifecycle` no longer accepts `ioredis` 5.

### Patch Changes

- Updated dependencies [[`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5), [`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - @hexok/ioredis-lifecycle@1.0.0
  - hexok@2.2.2

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`2e268ba`](https://github.com/crobinson42/hexok/commit/2e268bacdb2b553d7d556a894be24a83de88fa1a) Thanks [@crobinson42](https://github.com/crobinson42)! - `RedisBroadcast` runs on `@hexok/ioredis-lifecycle`, the lifecycle every hexok Redis adapter shares. `stop()` resolves within `stopTimeoutMs`, even when Redis is unreachable. A `publish()` or `subscribe()` still pending when `stop()` stops waiting rejects with `StoppedBeforeReply`.

  - `stopTimeoutMs` bounds all of `stop()`. It defaults to 1000.
  - `startTimeoutMs` makes `start()` reject with `StartTimeout` when Redis is not ready in time. It is unset by default, so `start()` waits for Redis.
  - `state` is `ready` from `start()` until `stop()`. Use it to gate traffic during startup and shutdown, not as a Redis health check.
  - `LifecycleError` and the `LifecycleState` type are exported. `LogSink` is the lifecycle's type.

  Upgrade notes from 0.1.0:

  - Lifecycle errors are a `LifecycleError` with a `code`: `NotStarted`, `Starting`, `Stopped`, `StoppedBeforeReply`, `StartTimeout`, or `EndedBeforeReady`. Branch on `code`. A call before `start()` no longer throws `broadcast: start() was not called`.
  - A `publish()` or `subscribe()` before `start()` resolves now rejects with `Starting` instead of waiting for Redis. Await `start()` first.
  - A `publish()` or `subscribe()` after `stop()` rejects with `Stopped`.
  - `stop()` no longer sends `UNSUBSCRIBE`. `QUIT` ends the subscriptions.
  - `unsubscribe()` never rejects with a lifecycle error.
  - Every log entry carries `adapter: 'broadcast'`. A connection error also carries `connection`, `publisher` or `subscriber`. A decode or handler failure carries `channel` and no `connection`.

### Patch Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`361dc33`](https://github.com/crobinson42/hexok/commit/361dc337e86f612b07b4a6d1df04c2d48483921f) Thanks [@crobinson42](https://github.com/crobinson42)! - `RedisBroadcast.start()` resolves once the publisher and the subscriber are ready. Connection errors go to the `LogSink`. `start()` rejects when a connection ends or `stop()` is called first, and a later `start()` can retry. `subscribe` resolves only after Redis confirms `SUBSCRIBE`, even when another `subscribe` to the channel is pending. A failed `SUBSCRIBE` removes the channel's handlers. `stop()` does not wait on an unreachable Redis.

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`e1f8069`](https://github.com/crobinson42/hexok/commit/e1f806987c22120e74d66c8f1d38e7a7dbffaa6e), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
  - @hexok/ioredis-lifecycle@0.1.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/broadcast-redis.

### Patch Changes

- Updated dependencies [[`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8), [`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6)]:
  - @hexok/broadcast@0.1.0
  - hexok@2.2.0
