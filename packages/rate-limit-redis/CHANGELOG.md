# @hexok/rate-limit-redis

## 0.1.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.1.0

### Minor Changes

- [#98](https://github.com/crobinson42/hexok/pull/98) [`32a81a1`](https://github.com/crobinson42/hexok/commit/32a81a1c96bb2f1b90840f68f0310d3abb254c07) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `@hexok/rate-limit-redis`: `RedisRateLimiter`, a token bucket on one Redis string per key and one Lua script. Each call has a `commandTimeoutMs` and rejects with `RateLimitError.Unavailable` when Redis does not answer in time. A take refused with `READONLY` after a failover is sent again to the new primary.

### Patch Changes

- Updated dependencies [[`88ec6eb`](https://github.com/crobinson42/hexok/commit/88ec6eb72eb118c09c35352b6f9cb92856574599)]:
  - @hexok/rate-limit@0.1.0
