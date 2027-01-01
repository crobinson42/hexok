# @hexok/schedule-coordinator-redis

## 1.2.2

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 1.2.1

### Patch Changes

- [#86](https://github.com/crobinson42/hexok/pull/86) [`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b) Thanks [@crobinson42](https://github.com/crobinson42)! - Recovers after a Redis failover that leaves the connection to the old primary open. Jobs take their locks on the new primary. Before, every tick failed until the connection closed. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
- Updated dependencies [[`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b)]:
  - @hexok/ioredis-lifecycle@1.5.0

## 1.2.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

### Patch Changes

- [#81](https://github.com/crobinson42/hexok/pull/81) [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd) Thanks [@crobinson42](https://github.com/crobinson42)! - A connection that stops answering without closing is replaced after 30 seconds without an answer. It could hang for about 15 minutes on Linux. The default comes from `@hexok/ioredis-lifecycle`, and a `socketTimeout` in the `redis` options wins.
- Updated dependencies [[`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267), [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd)]:
  - @hexok/ioredis-lifecycle@1.4.0

## 1.1.2

### Patch Changes

- [#78](https://github.com/crobinson42/hexok/pull/78) [`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9) Thanks [@crobinson42](https://github.com/crobinson42)! - An invalid Redis URL no longer puts the URL and its password on the error from `start()`. Fixed in `@hexok/ioredis-lifecycle`.
- Updated dependencies [[`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9)]:
  - @hexok/ioredis-lifecycle@1.3.0

## 1.1.1

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 1.1.0

### Minor Changes

- [#71](https://github.com/crobinson42/hexok/pull/71) [`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed) Thanks [@crobinson42](https://github.com/crobinson42)! - `redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.

### Patch Changes

- Updated dependencies [[`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed)]:
  - @hexok/ioredis-lifecycle@1.2.0

## 1.0.3

### Patch Changes

- [#59](https://github.com/crobinson42/hexok/pull/59) [`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47) Thanks [@crobinson42](https://github.com/crobinson42)! - Redis errors that the coordinator logs no longer hold command arguments. Each item of `command.args` is `[REDACTED]`, and arguments that Redis quotes are cut from the message.
  
  Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
- Updated dependencies [[`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47)]:
  - @hexok/ioredis-lifecycle@1.1.0

## 1.0.2

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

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

- [#9](https://github.com/crobinson42/hexok/pull/9) [`d356239`](https://github.com/crobinson42/hexok/commit/d3562394c485ac222b32c0ce14b2ec7edea968a9) Thanks [@crobinson42](https://github.com/crobinson42)! - `RedisScheduleCoordinator` runs on `@hexok/ioredis-lifecycle`. It has the same lifecycle, error codes, and log fields as the other Redis adapters.

  - `start()` resolves once Redis is ready. Connection errors go to the `logger`, and ioredis no longer prints "Unhandled error event".
  - `startTimeoutMs` makes `start()` reject with `StartTimeout` when Redis is not ready in time. It is unset by default, so `start()` waits.
  - `stopTimeoutMs` bounds all of `stop()`, even when Redis is unreachable. It defaults to 5000. A lock `stop()` cannot release expires after `lockTtlSec`.
  - A lock command queued during an outage settles on `stop()` and is logged with `StoppedBeforeReply`. Before, it never settled.
  - `state` returns the lifecycle state, such as `ready`. Use it to gate traffic during startup and shutdown.
  - `LifecycleError` and the `LifecycleState` type are exported from this package. `LogSink` is the lifecycle's type.

  Upgrade notes:

  - `stop()` now waits for running ticks, up to `stopTimeoutMs`, before it releases their locks. Ticks keep renewing while they wind down, so no other process runs the job until they finish. Before, `stop()` released the locks at once. A tick that ignores its signal holds `stop()` until `stopTimeoutMs`.
  - Renews go out every third of `lockTtlSec`, not every half. A tick whose lock is not renewed in time aborts a margin of `min(1000, TTL / 4)` ms before the lock can expire. Before, a renew that never answered did not abort the tick. A lock `SET` answered after that point, such as after an outage, releases the lock and skips `onTick`.
  - Each acquisition writes its own random token as the lock value, instead of one id per coordinator. A late renew or release from an earlier tick no longer acts on a later lock.
  - `register()` throws a `LifecycleError` with code `NotStarted`, `Starting`, or `Stopped`. Branch on `code`, not on the message. The old message `schedule: start() was not called` is gone.
  - `stop()` forgets registered jobs. Register them again after the next `start()`. Before, registering the same name after a restart threw.
  - Log fields are `{ adapter: 'schedule', job }`. `connection: 'commands'` is added only when a Redis command or connection failed. The old `name` field is now `job`. A lock command that `stop()` cut short is logged at `warn` with `code: 'StoppedBeforeReply'` in its fields. Lock loss and an unrenewed lock are logged at `warn`.
  - `CronScheduler.stop()` may return a promise that resolves once a running tick has finished. `CronPackageScheduler` returns one. A custom scheduler that returns `void` still works.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`e1f8069`](https://github.com/crobinson42/hexok/commit/e1f806987c22120e74d66c8f1d38e7a7dbffaa6e), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
  - @hexok/ioredis-lifecycle@0.1.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/schedule-coordinator-redis.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6), [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8)]:
  - hexok@2.2.0
  - @hexok/schedule-coordinator@0.1.0
