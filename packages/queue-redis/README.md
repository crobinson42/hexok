# @hexok/queue-redis

Redis Streams adapter for `@hexok/queue`. Install with `npm i @hexok/queue-redis`. Requires Redis 6.2 or newer and `ioredis` 6. Connections negotiate RESP3 and keep v5 reply shapes. Pass a structural logger and quarantine sink. This package does not depend on `@hexok/logger` or `@hexok/quarantine`.

The adapter class is closed. Its fields and helpers are private. Wrap it in your own adapter of the port when you need extra logic.

```ts
import { RedisQueue } from '@hexok/queue-redis';

const queue = new RedisQueue({
  redis: 'redis://127.0.0.1:6379',
  keepUnfinishedFor: { days: 7 },
});
await queue.start();
await queue.subscribe('emails', {
  consumerGroup: 'mailer',
  maxDeliveries: 'unlimited',
  handler: async (message) => {
    await send(message.payload);
  },
});
await queue.publish('emails', { to: 'ada@example.com' });
await queue.stop();
```

`keepUnfinishedFor` says how long a message waits for a subscriber to finish it. Pass `{ days: 7 }`, `{ hours: 2 }`, or `'forever'`. See [How long messages stay](#how-long-messages-stay).

## Guarantees

Delivery is at least once while the entry is in the stream. A message can reach a handler more than once, so make handlers idempotent. A message is removed unfinished only when `keepUnfinishedFor` passes, or when the topic is at a `maxLen` you set. Both are logged.

- An entry is acked with `XACK` only after its handler returns `'ack'`, `'drop'`, or nothing.
- An entry whose handler throws or returns `'retry'` stays pending, until `deliveries` reaches `maxDeliveries`. A thrown error follows the subscription's `onError`, which defaults to `'retry'`. `'ack'`, `void`, and `'drop'` still acknowledge on the last delivery. A retry at the ceiling is acknowledged. It is not a handler `'drop'`.
- `subscribe` requires `maxDeliveries`. There is no default. `'unlimited'` retries without a ceiling. A positive integer runs the handler at most that many times. The count is handoffs, not a duration. The default lease is 30 seconds. A restart consumes a count. Ten deliveries is not a promise of five minutes.
- `deliveries` is read from the pending list after each read or claim. It counts this handoff and every earlier handoff, including a crash that never acknowledged. A count past the ceiling does not call the handler. The entry is logged, parked when a sink is set, and acknowledged. A missing count is logged and left pending. It is not acknowledged.
- The ceiling is per subscriber. Two processes in one group can disagree during a deploy. The one that handles that delivery decides.
- After `visibilityMs`, `XAUTOCLAIM` in any consumer of the group claims a pending entry and delivers it again. A redelivery can arrive after newer entries.
- Every entry of a read batch is in the heartbeat from the moment the batch arrives until it settles. The heartbeat `XCLAIM`s those entries every `visibilityMs / 3`, so no consumer reclaims an entry that is running or waiting for a slot. The heartbeat is `XCLAIM` with the ids and then `JUSTID`. `JUSTID` does not increment the delivery count. Keep it. An empty snapshot does not call `XCLAIM`. `'retry'` removes the id from the heartbeat, so the entry goes idle and can be reclaimed.
- `XAUTOCLAIM` runs every `visibilityMs / 2`. A run is skipped while the previous one is still running. A run resumes at the cursor the last one left, and claims again while a full batch comes back, so a backlog of idle entries drains in one run instead of one batch per run. It ends on a short batch or when the scan wraps to the start.
- `concurrency` sets how many handlers of a subscription run at once. The default is 1. Reads and `XAUTOCLAIM` share that many slots. A read or a claim asks only for free slots, up to `batch`. `stop()` and `unsubscribe()` wait for every running handler.
- A handler that finishes while `stop()` or `unsubscribe()` waits is acked. Once they stop waiting, a handler that returns does not `XACK`. Its entry stays pending for another consumer.
- A consumer is never deleted while it owns a pending entry. Deleting it would drop those entries from the group, and no consumer could reclaim them.
- When a group is deleted under a subscription, a read and `XAUTOCLAIM` recreate it. A failed recreate is logged, and the subscription's reads back off.
- A pending entry deleted from the stream, by a cleanup or `XDEL`, is acked. Redis 7 drops it in `XAUTOCLAIM`. Redis 6.2 returns it as `nil` and keeps it pending, so the queue acks the consumer's pending entries that are gone from the stream.

### Processing order

Redis assigns new entries in stream order. Handlers can finish in a different order. With `concurrency: 1`, two workers in the same group can each run one handler.

Even with one worker, if A returns `'retry'` or throws with the default `onError`, the worker can run B while A waits for redelivery. The attempts can be A, B, A. A `{ retryInMs }` result schedules a new entry and does not reserve the original's place. A delayed publish joins the stream only when promoted.

### Reads

A queue reads every subscription over two connections, however many subscriptions it has.

- One blocking connection, the doorbell, runs `XREAD BLOCK blockMs` on every subscribed stream. It opens on the first `subscribe()` and closes when the last subscription ends.
- When a stream gains entries, the doorbell moves to the stream's newest entry with `XREVRANGE`, then wakes every subscription on that topic. A burst rings once.
- A woken subscription reads with `XREADGROUP` without `BLOCK` on the commands connection. It reads again while a read comes back full, at once or when a slot frees.
- A delivery takes one more round trip than a blocking group read: the doorbell's reply, then the group read. With several processes in one group, each process reads on each ring, and the reads that lose the race return nothing.
- `subscribe()` reads once, for entries already waiting. A topic subscribed during a doorbell read joins the next read, within `blockMs`, and the entries added in that gap ring at once.
- Every `visibilityMs / 2`, each subscription also reads without a ring. That catches an entry the doorbell missed, such as one in a stream deleted and created again with ids below the last one the doorbell saw.
- Groups, consumers, the heartbeat, `XAUTOCLAIM`, `maxDeliveries`, and quarantine stay per subscription.
- The doorbell sets its own timeouts from `blockMs`. A `commandTimeout`, `blockingTimeout`, or `socketTimeout` you set applies only to the commands connection, so it does not need to allow for `blockMs`.

While idle, a queue sends one `XREAD` every `blockMs`, one promote script every `promoteMs`, and, per subscription, one `XAUTOCLAIM` and one `XREADGROUP` every `visibilityMs / 2`.

### Delayed entries

`publish(topic, payload, { delayMs })` adds the entry to the sorted set `<delayedPrefix><topic>`, scored with its due time on the Redis clock, and resolves the member's id. It does not `XADD`. A script reads Redis `TIME`, so a publisher whose clock is ahead cannot make an entry due early. Omitted or 0 publishes now.

- A member is a random id, the `sensitive` flag, the group of a retry, and the encoded payload, so two identical payloads stay two entries. The id of a retry replacement is `<uuid>.<retries>`.
- While it has a subscription, a queue runs one script every `promoteMs` for all its subscribed topics. For each topic it moves due members into the stream with `XADD`, oldest first, at most 1,000 a run. Due is measured on the Redis clock. A due entry reaches a free slot within `promoteMs` plus a round trip.
- The script is atomic, so two processes promoting the same topic move each member once. A key of the wrong type fails only its own topic, and that failure is logged.
- On a topic whose publisher set `maxLen`, a run never fills the stream past 90% of it, and skips while the stream is at that mark, so the cap does not delete the entries it moves. The queue logs an error after promote runs have found the stream at its mark for one minute, and again every minute it stays there.
- Only a queue that subscribes to a topic promotes it. A delayed entry on a topic with no running subscriber waits in its set. It survives every restart, because it lives in Redis. `keepUnfinishedFor` counts from its due time.

### Retry results

A handler may return `{ retryInMs, payload? }`. One script adds the replacement to the delayed set and acks the entry. The replacement is due `retryInMs` from now on the Redis clock.

- The replacement goes only to the group that returned the result. It carries a `group` field, and every other group on the topic acks it without calling its handler or counting a delivery.
- The replacement carries `payload`, or the entry's own payload when it is omitted. It keeps the entry's `sensitive` flag. It is a new entry, so its delivery count starts at 1, and `maxDeliveries` does not count across it.
- `message.retries` counts the replacements before an entry. A publish has 0, and a replacement has its parent's count plus 1. The queue writes the count in the member's id as `<uuid>.<retries>`, and the promote script writes it to the entry as a `retries` field. An entry with 0 retries has no field, so it is byte for byte what 4.1 wrote. A missing or invalid field reads as 0. A crash or `'retry'` does not change it, and a republish from quarantine starts at 0. There is no `maxRetries`. A handler that retries with `{ retryInMs }` stops when it reads `message.retries` at its own limit and returns `'ack'` or `'drop'`.
- When the entry is no longer pending, such as when another consumer acked it, the script adds nothing.
- A `retryInMs` that is not a finite number, zero or more, or a `payload` that fails to encode, counts as a handler throw and follows `onError`.
- Once `stop()` or `unsubscribe()` stops waiting, a handler that returns a retry result runs no script. Its entry stays pending for another consumer.
- If Redis cannot store the replacement, the entry stays pending. If the ack fails, the script removes the replacement. The queue logs the failure.

### How long messages stay

The publisher decides, Redis remembers, and subscribers follow.

| Message | Stays |
| --- | --- |
| Finished by every group | Up to a day, and about the newest 10,000, so a group added later sees recent history. A large backlog can shorten it. |
| Not finished by every group | Until `keepUnfinishedFor` passes. Then it is removed, and a warning names the topic, the count, and the groups that were behind. |
| On a topic with no group | The same as not finished. |
| Delayed | Until it is due. `keepUnfinishedFor` counts from then, for an entry that no running subscriber moves into the stream. |

- `keepUnfinishedFor` takes effect when a process publishes. The first publish to a topic saves it in the hash at `keyPrefix`, one field per topic. A process that only subscribes uses the saved choice and not its own.
- When two publishers of a topic pass different choices, the most recently started one is used, and it logs a warning.
- With no saved choice, nothing is removed. A topic written only by 3.x publishers has none.
- Every process cleans the topics it publishes or subscribes to once a minute, so a topic is cleaned after its publisher is gone. A publisher also cleans on its first publish and every 1,000 publishes. One script finds the oldest unfinished entry and removes what is allowed in one step. A failure is logged and does not fail the publish.
- A shorter `keepUnfinishedFor` applies to messages that already wait.
- An abandoned group holds every message until the limit. With `'forever'`, it holds them until you destroy the group, with `maintain({ dropIdleGroups })` or `XGROUP DESTROY`.
- Messages that wait use Redis memory. 10 messages a second of 2 KB, with nothing finishing them, is about 13 GB in 7 days. The queue warns when 10,000 or more wait on a topic, and again every hour.

`maxLen` caps a topic when memory matters more than the messages. Past it, each publish deletes the oldest entries, finished or not, and the queue logs an error at most once a minute while unfinished ones are deleted. The cap is approximate. It is off by default.

### Quarantine

There is no dead-letter stream. An optional `quarantine` sink parks a failed encode or `XADD`, a missing payload, a decode failure, and a give-up. A parked deliver record has `source: 'queue'`, `operation: 'deliver'`, and `subject` `topic:id`. Those three fields are the same for a missing payload, a decode failure, and a give-up. A give-up is the one whose error message is `queue: deliveries exhausted`, with `attempts` set to the count. A sensitive give-up parks no payload. A handler `'drop'` is not parked. Without a durable sink, acknowledging a give-up discards the entry. Quarantine has no replay method. A republish is a new entry, so its delivery count starts at 1. An entry that `keepUnfinishedFor` or `maxLen` removes is not parked. An encode failure rejects `publish` and does not call `XADD`. A missing payload is acked after it is parked. So is a decode failure of the default `decode`. With a `decode` you pass, a decode failure follows `onError` and `maxDeliveries`, and parks `{ reason: 'decode-failed' }` only at the ceiling, as [Configuration](#configuration) says.

## Lifecycle

`start()` opens the commands connection and resolves once it is ready. It connects a client made with `lazyConnect`. A `start()` during a pending start joins it. A `start()` after `stop()` or a failed start opens a new connection.

`state` is `ready` from `start()` until `stop()`, even while Redis is down. It says whether the adapter accepts calls, not whether Redis answers. Use it to gate traffic during startup and shutdown, not as a Redis health check.

`subscribe()` creates the group with `MKSTREAM` if it is missing, reads the stream's newest id when the topic is new to the queue, and opens the doorbell connection if it is the first subscription. Each subscription has its own heartbeat and `XAUTOCLAIM`. A second `subscribe()` to the same topic and group rejects until the first is unsubscribed. A `subscribe()` whose group create finishes after `stop()` began rejects with `Stopped` and opens no connection.

`unsubscribe()` ends one subscription the way `stop()` ends them all. It stops the subscription's reads, and disconnects the doorbell connection when no subscription is left. It waits up to `stopTimeoutMs` for the subscription's handlers, including those `XAUTOCLAIM` dispatched, and acks those that finish. Then it removes the consumer when nothing is in flight. A `stop()` and a new `subscribe()` can run while it waits. `unsubscribe()` removes only its own subscription.

`stop()` does these steps within `stopTimeoutMs` in all, and always resolves:

1. It rejects a pending `start()` with `Stopped`. New calls reject with `Stopped`.
2. It clears every timer this package sets, stops every read, and disconnects the doorbell connection.
3. It waits for in-flight handlers, including those `XAUTOCLAIM` dispatched, and acks those that finish.
4. It removes each consumer that has nothing in flight.
5. A command still pending rejects with `StoppedBeforeReply`.
6. It sends `QUIT` on the commands connection, and disconnects it if `QUIT` does not settle in the time left.

A handler that calls `unsubscribe()` on its own subscription, or `stop()`, is not waited for, since it would wait for itself. Its entry is not acked and stays pending for another consumer. The subscription's other handlers are waited for and acked.

### Kept consumers

`stop()` and `unsubscribe()` keep a consumer whose entries must not be lost, and leave it for `XAUTOCLAIM` or `maintain()`. Each kept consumer logs one `warn` with its `reason`, and `queue.keptConsumers` lists `{ topic, group, consumer, reason }` for the newest 1,000 consumers kept since the last `start()`. The `warn` log is the complete record.

| `reason` | Why the consumer stayed |
| --- | --- |
| `inflight` | A delivery was still in flight, such as a handler that called `stop()` itself. |
| `not_ready` | The commands connection was not ready, so the removal was not sent. |
| `pending` | The removal script found that the consumer owns a pending entry, such as one that returned `'retry'`. |
| `timeout` | The call stopped waiting for handlers after `stopTimeoutMs`. |

A failed removal is logged at `error` and is not listed, because Redis may have run it. The list records what happened at the call. `XAUTOCLAIM` or `maintain()` can resolve a consumer later, and the list does not change.

### Errors

Calls outside `start()` and `stop()` reject with a `LifecycleError`.

| Code | When |
| --- | --- |
| `NotStarted` | `publish()`, `subscribe()`, or `maintain()` before `start()`, or after a failed start. |
| `Starting` | `publish()`, `subscribe()`, or `maintain()` while `start()` is pending. |
| `Stopped` | A call during or after `stop()`. A `start()` that `stop()` cancelled. |
| `StoppedBeforeReply` | `stop()` stopped waiting before Redis replied to `publish()`, `subscribe()`, or `maintain()`. Redis may or may not have run it. A `publish()` that rejects this way is parked with `outcome: 'unknown'`. |
| `StartTimeout` | The commands connection was not ready within `startTimeoutMs`. |
| `EndedBeforeReady` | The commands connection ended before it was ready, such as when `retryStrategy` gives up. |

`NotStarted`, `Starting`, and `Stopped` mean the call came at the wrong time. Fix the call order. Do not retry them. `StoppedBeforeReply` means Redis may or may not have run the command. The adapter is stopping, so do not retry on it. `StartTimeout` and `EndedBeforeReady` reject `start()` and close every connection. Call `start()` again, or exit and let the orchestrator restart the process.

Import `LifecycleError` from this package, or match on `error.code`. Matching on `code` also works across packages.

### Logs

Every log carries `adapter: 'queue'`. `connection` is `commands` or `blocking`, the doorbell, and appears only on a connection error or a failed Redis command. `topic` and `group` name the subscription. `id` is the stream entry id. `code` is the `LifecycleError` code.

| Event | Level | Fields |
| --- | --- | --- |
| A connection error | `error` | `adapter`, `connection` |
| A connection that ended after `start()` | `error` | `adapter`, `connection` |
| The server became a replica or the primary changed, so the connection reconnects | `warn` | `adapter`, `connection` |
| `QUIT` fails during `stop()` | `error` | `adapter`, `connection` |
| The stop cleanup threw | `error` | `adapter` |
| A failed `XREADGROUP`, `XCLAIM`, `XAUTOCLAIM`, `XPENDING`, group recreate, or consumer removal | `error` | `adapter`, `connection`, `topic`, `group` |
| A failed `XACK` | `error` | `adapter`, `connection`, `topic`, `group`, `id` |
| A failed retry script | `error` | `adapter`, `connection`, `topic`, `group`, `id` |
| A failed doorbell `XREAD` or `XREVRANGE` | `error` | `adapter`, `connection` |
| A failed promote script | `error` | `adapter`, `connection`, and `topic` when one topic's keys failed |
| Delayed entries held at the back-pressure mark for a minute, then every minute | `error` | `adapter`, `connection`, `topic`, `heldMs` |
| A failed cleanup script, after a publish or on the minute | `error` | `adapter`, `connection`, `topic` |
| Unfinished messages removed after `keepUnfinishedFor` | `warn` | `adapter`, `connection`, `topic`, `removed`, `removedDelayed`, `groups` |
| 10,000 or more messages wait, then every hour | `warn` | `adapter`, `connection`, `topic`, `waiting`, at least how many, and `group`, the one furthest behind |
| A topic at `maxLen` deletes unfinished messages, at most once a minute | `error` | `adapter`, `connection`, `topic`, `group` |
| Another publisher's choice was replaced by a different one | `warn` | `adapter`, `connection`, `topic`, `previous`, `current` |
| A background command that `stop()` cut short | `warn` | the failed command's fields, plus `code` |
| `stop()` or `unsubscribe()` kept a consumer | `warn` | `adapter`, `connection`, `topic`, `group`, `consumer`, `reason` |
| `unsubscribe()` stopped waiting for Redis to remove the consumer | `error` | `adapter`, `connection`, `topic`, `group` |
| A handler throws | `error` | `adapter`, `topic`, `group`, `id` |
| Deliveries exhausted | `error` | `adapter`, `topic`, `group`, `id`, `deliveries` |
| A delivery count is missing | `error` | `adapter`, `topic`, `group`, `id` |
| A payload fails to decode | `error` | `adapter`, `topic`, `group`, `id` |
| An `XINFO`, `XTRIM`, consumer removal, group destroy, or stream delete fails in `maintain()` | `error` | `adapter`, `connection`, `topic`, and `group` when it is about a group |
| The quarantine sink fails to park | `error` | `adapter` |

`NotStarted`, `Starting`, and `Stopped` from background work are not logged. An error returned to the caller, such as a failed `publish()` or a `maintain()` that `stop()` cut short, is not logged.

## When Redis is down

- During `start()`, ioredis retries, and each failed attempt is logged. Connection errors do not reject `start()`, so an app that boots before Redis waits for it. Set `startTimeoutMs` to fail instead.
- If `retryStrategy` gives up after `start()`, the connection ends and is logged at `error`. `state` stays `ready` and commands fail until `stop()` and `start()`. The default `retryStrategy` never gives up.
- During an outage, ioredis holds commands such as `XADD` and the group create in its offline queue. They wait for Redis. On `stop()`, a command queued that way rejects with `StoppedBeforeReply`.
- When a connection closes, ioredis sends the doorbell's read again once it reconnects, so the doorbell resumes without a restart. A test proves it for a dropped connection and for an outage that refuses connections and then recovers. Until the reconnect, the read does not settle, so `stop()`, and `unsubscribe()` of the last subscription, end it themselves.
- A network can drop a connection without closing it. When Redis does not answer a command for 30 seconds, the connection is replaced, the error is logged, and the unanswered commands are sent again. You do not need to set a timeout. Redis may have run a command before the connection went silent, so a publish can be written twice. The doorbell is replaced after `blockMs` plus 10 seconds.
- After a failover, the old primary can stay up as a read-only replica and keep the connection open. This adapter reconnects to the address you gave it when Redis refuses a write, or within 30 seconds when nothing writes. The refused publish is sent again. Redis replicates asynchronously, so a message published just before a failover can be missing on the new primary. See [What happens in an outage](https://crobinson42.github.io/hexok/outages/).
- `unsubscribe()` stops waiting after `stopTimeoutMs`. When it stops waiting for handlers, it logs at `warn` with reason `timeout` and leaves the consumer for `maintain()`. When it stops waiting for Redis to remove the consumer, it logs an `error`, and `maintain()` removes the consumer later. If Redis runs the late removal, the script still keeps a consumer that owns entries.
- When the commands connection is not ready, `stop()` and `unsubscribe()` skip removing the consumer and log at `warn` with reason `not_ready`, and `stop()` skips `QUIT` and disconnects. `maintain()` removes a consumer left that way.
- When Redis is unreachable, the process can stay alive for the ioredis `disconnectTimeout` after `stop()` resolves. That is 2 seconds by default. Set `disconnectTimeout` in the `redis` options to shorten it.

## Configuration

| Option | Default | Why |
| --- | --- | --- |
| `redis` | required | A URL, ioredis options, or `{ url, options }`, where what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest. Every connection uses it, but the doorbell connection sets its own timeouts. `maxRetriesPerRequest` is `null`, so a command waits through an outage. Options you pass win. |
| `keepUnfinishedFor` | required | `{ days: 7 }`, `{ hours: 2 }`, or `'forever'`. How long a message waits for every group to finish it. It takes effect when this process publishes. See [How long messages stay](#how-long-messages-stay). |
| `stopTimeoutMs` | `10000` | How long `stop()` and `unsubscribe()` wait for handlers, consumer removal, and `QUIT`. A handler still running is no longer waited for. It keeps running until the process exits, and its entry is not acked, so another consumer delivers it again after `visibilityMs`. So a stop shorter than `visibilityMs` is safe. |
| `startTimeoutMs` | unset | Unset, `start()` waits for Redis. Set it under an orchestrator, so `start()` rejects with `StartTimeout` and the process restarts. |
| `keyPrefix` | `'hexok:queue:'` | Each topic is the stream `<keyPrefix><topic>`. `maintain()` scans this prefix. The key that is the prefix alone holds each topic's saved `keepUnfinishedFor`. |
| `delayedPrefix` | `'hexok:queue-delayed:'` | Each topic's delayed entries are the sorted set `<delayedPrefix><topic>`. The default is outside `keyPrefix`, and `maintain()` skips these keys when a custom `keyPrefix` covers them. |
| `promoteMs` | `1000` | How often the queue moves due delayed entries of every subscribed topic into their streams, in one script. |
| `visibilityMs` | `30000` | How long an entry stays with a consumer that stopped heartbeating. After it, `XAUTOCLAIM` delivers it again. |
| `batch` | `10` | The most entries one `XREADGROUP` or `XAUTOCLAIM` asks for. A call asks for fewer when fewer slots are free. |
| `blockMs` | `1000` | How long one doorbell `XREAD` blocks before it reads again. A topic subscribed during a read joins the next one. |
| `maxLen` | unset | About the most entries a topic may hold. Past it, each publish deletes the oldest, finished or not. |
| `encode` | `JSON.stringify` | Turns a payload into the `payload` field. |
| `decode` | `JSON.parse` | Turns the `payload` field back. The default throws `queue: entry is not JSON` for a bad entry, without the text, and a failure parks the entry and acks it at once. Passing `decode`, even `JSON.parse`, opts into retry semantics: a decode error counts as a handler throw. It follows `onError`, which defaults to `'retry'`, and `maxDeliveries`, and the handler is not called. At the ceiling the queue logs `queue: deliveries exhausted`, parks `{ reason: 'decode-failed', raw }` with `attempts`, and acks. `'unlimited'` never parks. `onError: 'ack'` or `'drop'` acks the first failure and parks nothing. |
| `logger` | the console, `warn` and `error` only | A structural `LogSink`. `@hexok/logger` and `console` fit it. Pass a `NoopLogger` from `@hexok/logger` to print nothing. |
| `quarantine` | unset | A structural `ParkSink`, such as `@hexok/quarantine`. It receives what the queue cannot publish or deliver. |

On Kubernetes, a pod has `terminationGracePeriodSeconds` (30 by default) between `SIGTERM` and `SIGKILL`. An app stops its adapters one after another, so the server close plus every adapter's `stopTimeoutMs` must fit inside it. This adapter's default is 10000 ms.

Unset, `start()` waits for Redis, which suits compose-style boot. Set it under an orchestrator such as Kubernetes, so the process exits and is restarted.

## Redis ACL

This is the least-privilege user for this adapter. Replace `CHANGE_ME`.

```text
ACL SETUSER hexok-queue on >CHANGE_ME resetchannels ~hexok:queue:* ~hexok:queue-delayed:* -@all +xadd +xtrim +zadd +xgroup|create +xgroup|delconsumer +xgroup|destroy +xread +xrevrange +xreadgroup +xack +xpending +xclaim +xautoclaim +xinfo|stream +xinfo|groups +xinfo|consumers +xrange +xlen +zrangebyscore +zremrangebyscore +zrem +hget +hset +exists +eval +scan +time +del +info +client|setinfo
```

The key patterns follow `keyPrefix` and `delayedPrefix`. Scripts run with this user's rights, so the commands they send are listed too.

| Used by | Rules |
| --- | --- |
| `publish()` | `+xadd`, and `+eval +time +zadd` with `delayMs` |
| The cleanup script, in a process that publishes or subscribes | `+eval +time +hget +hset +exists +xinfo\|groups +xpending +xrange +xrevrange +xlen +xtrim +zremrangebyscore`, and `+xinfo\|consumers +xgroup\|delconsumer` in one that subscribes |
| The promote script, while any subscription runs | `+eval +hget +xlen +time +zrangebyscore +xadd +zrem` |
| The retry script, for a `{ retryInMs }` result | `+eval +time +zadd +xack +zrem` |
| `subscribe()`, reads, and acks | `+xgroup\|create +xrevrange +xreadgroup +xack +xpending +xclaim +xautoclaim` |
| The doorbell | `+xread +xrevrange` |
| Consumer removal script, in `stop()`, `unsubscribe()`, and `maintain()` | `+eval +exists +xinfo\|groups +xinfo\|consumers +xpending +xgroup\|delconsumer` |
| The script that acks entries gone from the stream, on Redis 6.2 | `+eval +xpending +xrange +xack` |
| `maintain()` | `+scan +xinfo\|stream +xinfo\|groups +xinfo\|consumers`, `+xtrim` with `retentionMs`, and `+xrange` with `dropIdleGroups` |
| `maintain()` group and stream scripts | `+eval +exists +xinfo\|groups +xinfo\|stream +xgroup\|destroy +xrange +time +del` |

A process with one role can drop the rest. `maintain()` is the only user of `+scan`, `+del`, `+xinfo|stream`, and `+xgroup|destroy`.

- `+info` is the ioredis ready check, on every connection, and the check for a failover every 30 seconds. `+client|setinfo` is the ioredis client tag. ioredis ignores a refused `CLIENT SETINFO`, but `ACL LOG` records each refusal.
- Redis 7.0 rejects `+client|setinfo` in `ACL SETUSER`, because it has no such subcommand. Remove that rule on 7.0.
- `HELLO`, `AUTH`, and `QUIT` need no rule. Redis does not check them against the ACL.
- Add `+select` when the URL names a database, and `+client|setname` when `connectionName` is set.

An integration test runs this line as a real user and fails if `ACL LOG` records a refusal.

### AOF and the default user

With AOF on, Redis writes a script that makes more than one write as a `MULTI`/`EXEC` block. When Redis loads the AOF on restart, it checks each `EXEC` against the rules of the `default` user, even when that user is `off`. The promote script (`XADD` and `ZREM`), the retry script (`XACK` and `ZADD`), and the cleanup script make more than one write. If `default` lacks the rules, Redis drops their writes since the last AOF rewrite. A promoted entry returns to its delayed set and is promoted again, so a handler can receive it twice. A retried entry loses its replacement, stays pending, and is delivered again after `visibilityMs`. A lost cleanup runs again. Redis logs each dropped block at startup with `NOPERM ACLs rules changed between the moment the transaction was accumulated and the EXEC call`.

Give `default` the rules and keep it off:

```text
user default off ~* &* +@all
```

An `off` user cannot log in, so the rules grant no connection any access.

## Sensitive messages

`publish(topic, payload, { sensitive: true })` adds a `sensitive` field to the entry. Other entries are unchanged. The handler still gets the payload. `sensitive` covers quarantine and the queue's own errors and logs. It does not encrypt the payload or remove it from Redis:

- An ack does not delete the stream entry. The payload stays until a cleanup removes the entry, up to a day after every group finished it, or when `keepUnfinishedFor` passes if that is sooner.
- A delayed entry holds its payload in the delayed set until a promote run moves it to the stream. Without a running subscriber, it stays in the set until `keepUnfinishedFor` passes.
- A `retryInMs` retry is a new entry with its own copy of the payload. The first entry stays in the stream.
- Removing an entry does not erase it. After an `XDEL` or a trim, its bytes can stay in a stream node that holds other entries, and in persistence files, replicas, and backups.

To keep a secret unreadable in Redis, encrypt it. The application owns the keys and keeps each one while an entry that needs it can still be delivered. Before publishers encrypt, deploy subscribers that read both forms. There are two places to encrypt:

- **Around `publish` and the handler.** Encrypt the payload, or only its secret field, before `publish`, and decrypt it in the handler. The application chooses which messages to encrypt. Both sides know the topic, so the cipher can authenticate it as additional data.
  - A decrypt error that the handler throws follows `onError`. With the default `'retry'`, the entry is delivered again up to `maxDeliveries`, so a key fixed in that time saves the message. At the ceiling, the entry is acked, and a sensitive one parks without its payload. With `'drop'`, the first error acks the entry and parks nothing.
  - To allow more time, return `{ retryInMs }` without a `payload`. The new entry keeps the encrypted payload and its delivery count starts at 1. `maxDeliveries` does not limit these retries, so the application does, with `message.retries`.
  - When a handler returns `{ retryInMs, payload }`, encrypt that `payload` too. The queue stores it as it is given.
- **In `encode` and `decode`.** They cover stream entries, delayed entries, and retries, including a replacement `payload`, for every topic of the instance. They do not get the topic or the `sensitive` flag. Every publisher and subscriber of a topic needs a matching pair. A message that is not `sensitive` still parks its plain payload after a failed publish or a give-up.
  - A `decode` error follows `onError` and `maxDeliveries`, as a handler throw does, and the handler is not called. With the default `'retry'`, a key fixed in time saves the entry. At the ceiling the entry is acked and parked. With a wrong key, the subscriber's groups retry every entry they read, on every topic, until it reaches the ceiling. With `onError: 'drop'` or `'ack'`, the first error acks the entry and parks nothing.

In quarantine, errors, and logs:

- A failed encode or `XADD` parks `{ sensitive: true }` in place of the payload. Its parked error is `queue: encode failed` or `queue: XADD failed` with the original `name` and `code`.
- A failed encode rejects with `queue: encode failed` and the original `name` and `code`.
- A failed `XADD` rejects with a copy of the Redis error that keeps `name`, `message`, and `code`. It drops `command`. A `LifecycleError` holds no payload and is thrown as it is.
- A failed `ZADD` for a delayed publish, and a failed retry script, are scrubbed the same way for every entry, sensitive or not, before they are thrown or logged.
- A failed `XADD` for a message that is not sensitive rejects with the Redis error. It keeps `command.name`.
- An error from one of the queue's own Redis commands holds no command arguments, whether the queue throws or logs it and whether the entry is sensitive or not. Where the error keeps `command`, its `args` are redacted. Arguments that Redis quotes are cut from the message.
- A decode failure of an entry that is not sensitive logs `queue: decode failed` with what `decode` threw as `cause`, so a thrown value that is not an `Error` stays visible.
- A sensitive entry that fails to decode parks no `raw`. Its log says only `queue: decode failed`. At the ceiling it parks `{ reason: 'decode-failed', sensitive: true }`.
- An error the handler throws is logged as thrown.

A parked record's `context` is `{ adapter: 'redis' }`. A `publish()` that rejects with `StoppedBeforeReply` is parked too, with `context` `{ adapter: 'redis', outcome: 'unknown' }`, since Redis may have stored it. A replay from quarantine can then deliver it twice.

## Maintenance

The queue cleans itself, so no topic needs `maintain()`. Use it to remove abandoned groups and streams, or to see what is stuck. It scans the key prefix.

- `dryRun` defaults to true and does not write. The report lists what a real run would do.
- `retentionMs` trims each stream in the run to that age, finished or not. It trims past unfinished entries, so it breaks the topic's `keepUnfinishedFor` promise. Unset, `maintain()` does not trim.
- `idleConsumerMs` removes `hexok:` consumers idle that long that own no pending entries. A consumer of another client is never removed. A subscribed queue already removes those idle for an hour on its own topics.
- `dropIdleGroups` destroys a group only when it has no consumers, no pending entries, no entry after its last-delivered id, and a last-delivered id older than `idleMs`. Destroying it drops the cursor. A group whose workers are down keeps its unread backlog, and the report lists it in `skipped` with the reason `unread-entries` and its `group`, in a dry run too. A group that never delivered is skipped with `never-delivered` and its `group`.
- `dropIdleStreams` deletes a key only when it has no groups and its last id is older than `idleMs`.
- `0-0` is never treated as old.
- `topics` limits the run to those topics instead of a scan.

The report lists what was trimmed, removed, destroyed, and deleted. `trimmed` lists a topic only when the trim removed entries. A dry run lists a topic whose first entry is older than `retentionMs`, and the real trim may remove nothing from it. It lists `stuck` groups whose pending entries have no consumer, or belong to an idle consumer. It lists `skipped` keys with a reason.

`maintain()` decides from `XINFO`, and Redis can change before it acts. Each removal is one Lua script that checks again and acts in one step. A consumer is removed only while `XPENDING` shows it owns no entry. A group is destroyed only while it has no consumers, nothing pending, and no entry after its last-delivered id. A stream is deleted only while it has no groups and its last id is still old, measured on the Redis clock. What a script keeps, and what another run removed first, is not reported as removed, destroyed, or deleted, and is not logged. `unsubscribe()` and `stop()` use the same consumer script. A consumer kept with pending entries, such as one that returned `'retry'`, is left for `XAUTOCLAIM` or a later `maintain()`.

`stop()` interrupts `maintain()`, which then rejects with the `LifecycleError` code.

## Upgrade to 4.2

1. `message.retries` is new. Nothing needs to change. `RedisQueue` sets it on every message.
2. If you pass `decode`, a decode failure used to ack the entry and park it. It now follows `onError` and `maxDeliveries`, like a handler throw. A `decode` that throws on bad input retries it until the ceiling, then parks it. Set `onError: 'drop'` to ack on the first failure. The default `decode` is unchanged.
3. Deploy processes in any order. A 4.1 or earlier process promotes a retry replacement without its `retries` field, so the count restarts at 0 for that entry. Nothing is lost. Until the last 4.1 or earlier process that subscribes to a topic is gone, a count can be lower than the real one.

## Upgrade from 3.x

1. Add `keepUnfinishedFor` to every `new RedisQueue`. Remove `retentionMs` and `trim`, which now throw.
2. Remove a `maxLen` that only made room for finished messages. 3.x capped every topic at 10,000. 4.0 has no cap unless you set one.
3. For a restricted Redis user, add `+hget +hset +zremrangebyscore`, and give a user that only publishes the rules of the cleanup script. Without them, messages are still delivered, but nothing is removed, and an error is logged.
4. Remove a `maintain({ retentionMs })` cron. It trims past unfinished messages, so it breaks `keepUnfinishedFor`.

Deploy processes in any order. 3.x and 4.0 read each other's messages. Until the last 3.x process that publishes or subscribes to a topic is gone, its 3.x limits still apply there.

Before a rollback to 3.x, let the backlog drain. A 3.x process trims a topic to its own `maxLen` and age, so it deletes messages that wait past them.

## Upgrade from 2.x

Go straight to 4.x. You do not need to stop at 3.x. Make the changes in [Upgrade from 3.x](#upgrade-from-3x), and these from 3.0 and 3.1:

1. For a restricted Redis user, add `+xread +xrevrange` before you deploy, or `subscribe()` fails with `NOPERM`. A user with the 2.1 rules also needs `+hget +hset +zremrangebyscore`. A user that only publishes needs the rules of the cleanup script. See [Redis ACL](#redis-acl).
2. Check alert rules and log queries. A doorbell connection error carries `adapter` and `connection: 'blocking'`, without `topic` or `group`. The back-pressure log carries `topic` and no `group`. A failed promote script carries `topic` when one topic's keys failed, and neither `topic` nor `group` when the whole script failed.
3. Without a `logger`, warnings and errors go to the console. 2.x printed nothing. Pass a `NoopLogger` from `@hexok/logger` to keep it quiet.

The Redis format is the same as in 2.x. Stream entries carry `payload`, and `sensitive` and `group` when set. Delayed members keep their shape. 4.x keeps existing groups and their positions. An entry pending on a 2.x consumer is claimed after `visibilityMs`, and its delivery count carries over. A retry that 2.x scheduled is delivered, with `message.retries` at 0.

Deploy processes in any order. Until the last 2.x process that publishes or subscribes to a topic is gone, 2.x trimming still applies there, whether or not every group finished the entries. A 2.x process caps the stream near 10,000 entries and removes entries older than its `retentionMs`, a day by default. A 2.x process that promotes a retry replacement drops its `retries` count, so the count restarts at 0.

After the last 2.x process is gone, a 4.x process that subscribes removes the dead 2.x consumers once they have been idle for an hour and own no pending entry. Nothing needs to run. It does this only for a topic that a 4.x process has published to, because that publish saves the topic's `keepUnfinishedFor`. For any other topic, run `maintain({ idleConsumerMs, dryRun: false })`. A run with the default `dryRun: true` first shows what it would remove.

Before a rollback to 2.x, let the backlog drain. A 2.x process trims a topic to its own `maxLen` and age, so it deletes messages that wait past them.
