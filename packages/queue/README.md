# @hexok/queue

Queue port. Install with `npm i @hexok/queue`. A Redis Streams adapter is `@hexok/queue-redis`.

```ts
import { Queue, type QueueHandler } from '@hexok/queue';
```

`publish` resolves a broker id. `subscribe` requires `consumerGroup` and `maxDeliveries`. There is no default. A positive integer runs the handler at most that many times. `'unlimited'` retries without a ceiling. `deliveries` on the message is the 1-based handoff count, including a crash that never acknowledged. It is stored with the entry, not in the process. A handler return of `'ack'`, `void`, or `'drop'` acknowledges, including on the last delivery. `'retry'` leaves the entry pending until the ceiling. A throw uses `onError`, which defaults to `'retry'`. A retry at the ceiling is acknowledged. It is not a handler `'drop'`. There is no dead-letter stream. A Redis adapter can park a failed publish, a missing payload, a decode failure, or a give-up when a quarantine sink is passed. A handler `'drop'` is not parked. Without a durable sink, a give-up discards.

Pass `{ sensitive: true }` as the third `publish` argument for a payload that holds a secret, such as a one-time code or a reset link. An adapter then parks and logs that message without its payload. `sensitive` does not encrypt the payload or remove it from the broker. The adapter's README says what the broker keeps. `@hexok/queue-redis` does this from 0.2.0. Its 0.1 release ignores `sensitive`.

Pass `{ delayMs }` to `publish` to deliver no sooner than that many milliseconds from now. Omitted or 0 publishes now. A handler may return `{ retryInMs, payload? }` to acknowledge the entry and publish its replacement after `retryInMs`, in one step. The replacement carries `payload`, or the same payload when it is omitted, and starts at delivery 1. Only the consumer group that returned the result handles the replacement.

`retries` on the message counts the `{ retryInMs }` replacements before an entry. A publish has 0, and a replacement has its parent's count plus 1. A crash or a `'retry'` does not change it, and `deliveries` still starts at 1. The port has no `maxRetries`. A handler that retries with `{ retryInMs }` reads `retries` and stops at its own limit. The field is optional on the type, and `@hexok/queue-redis` and `MemoryQueue` always set it.

`concurrency` on `subscribe` limits how many handlers run at once in that subscription. It defaults to 1. Two workers in the same consumer group can each run one handler. The port does not guarantee FIFO processing. Even with one worker, a newer message can finish before an older one that needs a retry.

An adapter honours `delayMs`, `concurrency`, and a retry result, or throws. An adapter that cannot delay throws on `delayMs` and on a retry result. It never delivers early.

## MemoryQueue

`MemoryQueue` is a queue that runs in the process, for tests. It follows the port as `@hexok/queue-redis` does: consumer groups with a `startFrom` cursor, `maxDeliveries`, `onError`, `concurrency`, `delayMs`, `retries`, and `{ retryInMs }` replacements that keep `sensitive`. Both run the same contract suite. A payload goes through JSON, so a handler reads what Redis would give it. A payload JSON cannot hold rejects `publish` with the `TypeError` `JSON.stringify` throws, as `RedisQueue` does. `undefined` is accepted, as in Redis, and is never delivered.

```ts
import { MemoryQueue } from '@hexok/queue';

const queue = new MemoryQueue({ visibilityMs: 30_000 });
await queue.start();
await queue.subscribe('jobs', { consumerGroup: 'billing', maxDeliveries: 3, handler });
await queue.publish('jobs', { id: 'a' }, { delayMs: 5_000 });
await queue.drain(); // nothing is due yet
await queue.advance(5_000); // the clock moves, and the entry is delivered
```

| Option | Default | |
| --- | --- | --- |
| `deliver` | `'manual'` | `'manual'` delivers when the test calls `drain()` or `advance()`. `'onPublish'` also drains after each `publish` and `subscribe`. |
| `visibilityMs` | 30,000 | How long after a `'retry'` or a throw the entry is delivered again on the clock. |
| `now` | 0 | The clock's start, in milliseconds. |

- Within one `drain()` round, each subscribed group's ready entries go to their handlers at the same time, and up to `concurrency` of one subscription's do, as on Redis. Groups do not take turns like a FIFO fake, so a race between two groups, such as two projections that write the same row, shows up in a test.
- A test that expects a retried entry to settle calls `advance(ms)` past the retry delay, a `{ retryInMs }` or `visibilityMs`. `drain()` does not move the clock, so it leaves the entry waiting.
- There is no timer. Time is the `now` clock, and only `advance(ms)` moves it. `advance` stops at each time a delayed entry or a retry comes due, and drains there. `drain()` delivers every entry that is ready now, and a `'retry'` is ready again `visibilityMs` later. A handler that returns `{ retryInMs: 0 }` every time makes an entry that is ready at once, again and again. `drain()` and `advance()` stop after 10,000 rounds and reject with `memory queue: drain did not settle after 10000 rounds`.
- Like `RedisQueue`, it needs `await queue.start()`. `publish` and `subscribe` reject before `start()` and after `stop()` with `queue: not started. Call and await start() before publish().` and `queue: stop() was called. Call start() again before publish().`
- A `startFrom` id that Redis would refuse, such as `{ afterStreamId: 'garbage' }`, rejects `subscribe`.
- `published`, `handoffs`, and `gaveUp` record every `publish`, handler call, and give-up. `waiting` counts the entries not finished. `now` is the clock. `stop()` waits for a drain in progress and ends the subscriptions.
- A give-up is a retry at the ceiling, or an entry with no JSON payload. `gaveUp` leaves out the payload of a sensitive entry.
- It models no crash, no second consumer in one group, and no `keepUnfinishedFor`. Use `@hexok/queue-redis` against a real Redis for those.
