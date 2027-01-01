# @hexok/queue

## 2.1.2

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 2.1.1

### Patch Changes

- [#98](https://github.com/crobinson42/hexok/pull/98) [`7e4088a`](https://github.com/crobinson42/hexok/commit/7e4088a500ff1555f1d665c8eaa1a16af7af6f80) Thanks [@crobinson42](https://github.com/crobinson42)! - The `MemoryQueue` README and TSDoc say that a drain round runs each group's ready entries at the same time, up to `concurrency` per subscription, as Redis does, and that a test which expects a retried entry to settle calls `advance(ms)` past the retry delay, not `drain()`.

## 2.1.0

### Minor Changes

- [#96](https://github.com/crobinson42/hexok/pull/96) [`6696a99`](https://github.com/crobinson42/hexok/commit/6696a99f8e8ae4cf357bb65202f9edc0d4a3b9be) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `retries` to `QueueMessage`, and export `MemoryQueue`. `retries` counts the `{ retryInMs }` replacements before an entry. A publish has 0, and a replacement has its parent's count plus 1. A crash or a `'retry'` does not change it, and `deliveries` still starts at 1. It is optional on the type, so an adapter written before this release still satisfies it, and `RedisQueue` and `MemoryQueue` always set it. There is no `maxRetries`: a handler reads `retries` and stops at its own limit.
  
  `MemoryQueue` runs in the process, for tests. It follows the port: consumer groups with `startFrom`, `maxDeliveries`, `onError`, `concurrency`, `delayMs`, `retries`, and `{ retryInMs }` replacements. Payloads go through JSON. Its clock moves with `advance(ms)`, and `drain()` delivers what is ready. The README lists its options and what it records. Like `RedisQueue`, it needs `start()`: `publish` and `subscribe` reject before it and after `stop()`. `drain()` and `advance()` reject after 10,000 rounds, which a handler that always returns `{ retryInMs: 0 }` reaches.

## 2.0.2

### Patch Changes

- [#55](https://github.com/crobinson42/hexok/pull/55) [`546a3f6`](https://github.com/crobinson42/hexok/commit/546a3f654ad42e165b5e901e8456ab36b882a84b) Thanks [@crobinson42](https://github.com/crobinson42)! - The docs say that `sensitive` does not encrypt the payload or remove it from the broker.

## 2.0.1

### Patch Changes

- [#54](https://github.com/crobinson42/hexok/pull/54) [`b72b769`](https://github.com/crobinson42/hexok/commit/b72b769700ad93a929dcdfd9c4e520c854326864) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says which adapter versions support `sensitive`. The 0.1 adapters ignore it. `@hexok/sms-twilio` 0.1 parks the body of a sensitive message.

## 2.0.0

### Major Changes

- [#23](https://github.com/crobinson42/hexok/pull/23) [`8f45f44`](https://github.com/crobinson42/hexok/commit/8f45f4450ae01cc9ac376d5ddf026cfa458be2bf) Thanks [@crobinson42](https://github.com/crobinson42)! - `publish` takes `delayMs`, `subscribe` takes `concurrency`, and a handler may return `{ retryInMs, payload? }` to acknowledge the entry and publish its replacement after a delay, in one step. Only the consumer group that returned the result handles the replacement. Every adapter must honour all three or throw. An adapter that cannot delay throws on `delayMs` and on a retry result.

## 1.0.0

### Major Changes

- [`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985) Thanks [@crobinson42](https://github.com/crobinson42)! - `subscribe` requires `maxDeliveries`. A positive integer runs the handler at most that many times. `'unlimited'` keeps retrying. A retry at the ceiling is acknowledged. The Redis adapter reads the pending delivery count and parks a give-up when a sink is set. A give-up is `source: 'queue'`, `operation: 'deliver'`, subject `topic:id`, and error `queue: deliveries exhausted`. Quarantine has no replay method. A republish is a new entry.

### Patch Changes

- Updated dependencies [[`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - hexok@2.2.2

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`a2ef655`](https://github.com/crobinson42/hexok/commit/a2ef655e3219fc91ae783f8f662107359e1bc253) Thanks [@crobinson42](https://github.com/crobinson42)! - `SmsMessage` and `EmailMessage` take `sensitive`. `Queue.publish` takes `{ sensitive }` as a third argument. An adapter keeps a sensitive message's content out of quarantine and logs.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/queue.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6)]:
  - hexok@2.2.0
