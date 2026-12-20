---
"@hexok/queue": minor
---

Add `retries` to `QueueMessage`, and export `MemoryQueue`. `retries` counts the `{ retryInMs }` replacements before an entry. A publish has 0, and a replacement has its parent's count plus 1. A crash or a `'retry'` does not change it, and `deliveries` still starts at 1. It is optional on the type, so an adapter written before this release still satisfies it, and `RedisQueue` and `MemoryQueue` always set it. There is no `maxRetries`: a handler reads `retries` and stops at its own limit.

`MemoryQueue` runs in the process, for tests. It follows the port: consumer groups with `startFrom`, `maxDeliveries`, `onError`, `concurrency`, `delayMs`, `retries`, and `{ retryInMs }` replacements. Payloads go through JSON. Its clock moves with `advance(ms)`, and `drain()` delivers what is ready. The README lists its options and what it records. Like `RedisQueue`, it needs `start()`: `publish` and `subscribe` reject before it and after `stop()`. `drain()` and `advance()` reject after 10,000 rounds, which a handler that always returns `{ retryInMs: 0 }` reaches.
