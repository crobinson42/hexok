# @hexok/ioredis-lifecycle

## 1.5.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 1.5.0

### Minor Changes

- [#86](https://github.com/crobinson42/hexok/pull/86) [`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b) Thanks [@crobinson42](https://github.com/crobinson42)! - Clients follow the primary after a failover that leaves their connections open. Before, the old primary stayed connected as a read-only replica: writes failed with `READONLY` until the connection closed, reads returned old data, and pub/sub messages were lost with no error.
  
  `openRedis` now sets a `reconnectOnError` that reconnects and sends a refused write again, at most once in 5 seconds. The lifecycle also asks Redis for its role every 30 seconds with `INFO`, and reconnects every client when the primary changed. Each reconnect is logged at `warn`. Your own `reconnectOnError` replaces both, and `null` turns them off.

## 1.4.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

- [#81](https://github.com/crobinson42/hexok/pull/81) [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd) Thanks [@crobinson42](https://github.com/crobinson42)! - `openRedis` sets `socketTimeout` to 30 seconds. When Redis sends nothing for that long while a command waits, ioredis reconnects and sends the unanswered commands again. A connection that went silent without closing could hang for about 15 minutes on Linux. An idle connection is not affected. A `socketTimeout` you pass wins, and `undefined` turns it off.
  
  If your own adapter opens a client with `openRedis` for a command that blocks 30 seconds or longer, or forever, pass a `socketTimeout` above the block, or `undefined`. The README shows the timeouts a blocking connection needs.

## 1.3.0

### Minor Changes

- [#78](https://github.com/crobinson42/hexok/pull/78) [`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9) Thanks [@crobinson42](https://github.com/crobinson42)! - `openRedis` no longer throws an error that holds the Redis URL and its password. A URL that does not parse throws a `TypeError` with the same `ERR_INVALID_URL` code and no `input`.

## 1.2.1

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0bc84de`](https://github.com/crobinson42/hexok/commit/0bc84de92c54d88451e41005b8f0b51abca984a3) Thanks [@crobinson42](https://github.com/crobinson42)! - Document and test the ioredis 6.1 behavior that ends reconnecting clients when they are disconnected.

## 1.2.0

### Minor Changes

- [#71](https://github.com/crobinson42/hexok/pull/71) [`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed) Thanks [@crobinson42](https://github.com/crobinson42)! - `redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.

## 1.1.0

### Minor Changes

- [#59](https://github.com/crobinson42/hexok/pull/59) [`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47) Thanks [@crobinson42](https://github.com/crobinson42)! - Errors no longer hold Redis command arguments, which can be a payload or the Redis password. This covers the errors `run()` and `context.run` reject with and the errors the lifecycle logs. With ioredis 6.0.0, a rejected login logged the password. ioredis 6.1.0 redacts it in `command.args`, but not where Redis quotes it in the message, which happens when `AUTH` is disabled.
  
  `run()` used to pass a command's error through unchanged. It still rejects with the same error object, with its class, `code`, and `command.name`. Each item of `command.args` is now `[REDACTED]`. Arguments that Redis quotes in an unknown-command error are cut from `message` and `stack`. If the error has `previousErrors`, those errors are redacted too.
  
  `run()` does not look inside a resolved value, such as the pairs from a pipeline's `exec()`. Check the pairs inside the `run()` callback and throw the error there, so it is redacted.
  
  If an earlier version may have logged a rejected login, check those logs and change the password if it is there.

## 1.0.1

### Patch Changes

- [#37](https://github.com/crobinson42/hexok/pull/37) [`6781e48`](https://github.com/crobinson42/hexok/commit/6781e488d102d3a9b857ee7b79319145b19e314c) Thanks [@crobinson42](https://github.com/crobinson42)! - The `hexok` README says the npm package ships the agent skill at `node_modules/hexok/skills/hexok`. The `@hexok/ioredis-lifecycle` README says an application's own Redis adapter may import it.
- Updated dependencies [[`6781e48`](https://github.com/crobinson42/hexok/commit/6781e488d102d3a9b857ee7b79319145b19e314c)]:
  - hexok@2.2.9

## 1.0.0

### Major Changes

- [`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5) Thanks [@crobinson42](https://github.com/crobinson42)! - Require `ioredis` 6. Connections negotiate RESP3 and keep v5 reply shapes. `@hexok/ioredis-lifecycle` no longer accepts `ioredis` 5.

### Patch Changes

- Updated dependencies [[`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - hexok@2.2.2

## 0.1.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`e1f8069`](https://github.com/crobinson42/hexok/commit/e1f806987c22120e74d66c8f1d38e7a7dbffaa6e) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial release of `@hexok/ioredis-lifecycle`, the shared ioredis connection lifecycle for hexok Redis adapters. `RedisLifecycle` waits for every client to be ready on `start()`, logs every client error, guards each command by state, and makes `stop()` finish within `stopTimeoutMs` even when Redis is unreachable. A command still pending when `stop()` stops waiting rejects with `StoppedBeforeReply`. Errors are a `LifecycleError` catalog matched on `code`. A client that ends after `start()` is logged at `error`. Also exports `openRedis`, `sleep`, and the `LogSink` type.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
