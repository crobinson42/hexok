# @hexok/auth-redis

## 0.4.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.4.0

### Minor Changes

- [#103](https://github.com/crobinson42/hexok/pull/103) [`5085d97`](https://github.com/crobinson42/hexok/commit/5085d975d5a63c18084529f894e8eba60ded91cb) Thanks [@crobinson42](https://github.com/crobinson42)! - Adds `RedisOneTimeCodes`, the Redis adapter for the `OneTimeCodes` port of `@hexok/auth`. `RedisSessionStore` does not change. Upgrade it together with `@hexok/auth`.

### Patch Changes

- Updated dependencies [[`bac0b0d`](https://github.com/crobinson42/hexok/commit/bac0b0d93bd969a745839449222fe1accc0448e9), [`d54d73a`](https://github.com/crobinson42/hexok/commit/d54d73a69de6dea0234ab65279e5e5a49b1dde67)]:
  - @hexok/auth@0.3.0

## 0.3.0

### Minor Changes

- [#93](https://github.com/crobinson42/hexok/pull/93) [`c0425e7`](https://github.com/crobinson42/hexok/commit/c0425e70b3c62bdc94597b4c6d1470fb4f1aa3c6) Thanks [@crobinson42](https://github.com/crobinson42)! - The `@hexok/auth` range is now `^0.2.0`, because `@hexok/auth` 0.2.0 changes `MemorySessionStore` and a 0.x minor is outside the old `^0.1` range. `RedisSessionStore` does not change. Upgrade `@hexok/auth-redis` together with `@hexok/auth` 0.2.0.

### Patch Changes

- Updated dependencies [[`c0425e7`](https://github.com/crobinson42/hexok/commit/c0425e70b3c62bdc94597b4c6d1470fb4f1aa3c6)]:
  - @hexok/auth@0.2.0

## 0.2.5

### Patch Changes

- [#86](https://github.com/crobinson42/hexok/pull/86) [`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b) Thanks [@crobinson42](https://github.com/crobinson42)! - Recovers after a Redis failover that leaves the connection to the old primary open. Opening a session no longer fails until the connection closes, and a lookup reaches the new primary within 30 seconds. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
- Updated dependencies [[`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b)]:
  - @hexok/ioredis-lifecycle@1.5.0

## 0.2.4

### Patch Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

- [#81](https://github.com/crobinson42/hexok/pull/81) [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd) Thanks [@crobinson42](https://github.com/crobinson42)! - A connection that stops answering without closing is replaced after 30 seconds without an answer. It could hang for about 15 minutes on Linux. The default comes from `@hexok/ioredis-lifecycle`, and a `socketTimeout` in the `redis` options wins.
- Updated dependencies [[`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267), [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd)]:
  - @hexok/ioredis-lifecycle@1.4.0

## 0.2.3

### Patch Changes

- [#78](https://github.com/crobinson42/hexok/pull/78) [`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9) Thanks [@crobinson42](https://github.com/crobinson42)! - An invalid Redis URL no longer puts the URL and its password on the error from `start()`. Fixed in `@hexok/ioredis-lifecycle`.
- Updated dependencies [[`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9)]:
  - @hexok/ioredis-lifecycle@1.3.0

## 0.2.2

### Patch Changes

- [`e11281f`](https://github.com/crobinson42/hexok/commit/e11281f8f358ce16441f6fd36180b9463470c12a) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says that with AOF on, the `default` user needs command and key rules, even when it is off. Redis checks each `MULTI`/`EXEC` in the AOF against that user on restart. Without the rules it drops every session `open` since the last rewrite.

## 0.2.1

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.2.0

### Minor Changes

- [#71](https://github.com/crobinson42/hexok/pull/71) [`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed) Thanks [@crobinson42](https://github.com/crobinson42)! - `redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.

### Patch Changes

- Updated dependencies [[`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed)]:
  - @hexok/ioredis-lifecycle@1.2.0

## 0.1.1

### Patch Changes

- [#59](https://github.com/crobinson42/hexok/pull/59) [`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47) Thanks [@crobinson42](https://github.com/crobinson42)! - A failed `open()` no longer exposes the identity in its error. Errors from `open()`, `resolve()`, and `close()` have `[REDACTED]` for each item of `command.args`, and arguments that Redis quotes are cut from the message.
  
  Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
- Updated dependencies [[`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47)]:
  - @hexok/ioredis-lifecycle@1.1.0

## 0.1.0

### Minor Changes

- [#27](https://github.com/crobinson42/hexok/pull/27) [`00ac335`](https://github.com/crobinson42/hexok/commit/00ac335826023487f88ba51530ab5c4d7204c9c1) Thanks [@crobinson42](https://github.com/crobinson42)! - New package. `RedisSessionStore` keeps `@hexok/auth` sessions in Redis on `@hexok/ioredis-lifecycle`. Each session is one hash under a SHA-256 of its id, typed and checked by a Standard Schema of the identity. `resolve` enforces the absolute end and slides the idle TTL in one script. `sessionKey` gives a session's key for debugging.

### Patch Changes

- Updated dependencies [[`1c81cd3`](https://github.com/crobinson42/hexok/commit/1c81cd3c5b4a9490c7746b9a7b6ead35decc8038), [`f7d659f`](https://github.com/crobinson42/hexok/commit/f7d659f76589371c827b972cb98c30cedac40653)]:
  - @hexok/auth@0.1.0
  - hexok@2.2.6
