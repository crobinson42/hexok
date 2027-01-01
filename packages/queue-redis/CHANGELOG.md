# @hexok/queue-redis

## 4.2.2

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 4.2.1

### Patch Changes

- [#101](https://github.com/crobinson42/hexok/pull/101) [`dd90736`](https://github.com/crobinson42/hexok/commit/dd907367194592813532ea709394585f28c4b705) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says how to upgrade from 2.x.

## 4.2.0

### Minor Changes

- [#96](https://github.com/crobinson42/hexok/pull/96) [`790a90d`](https://github.com/crobinson42/hexok/commit/790a90d8395ffeed624ace02f1d6b83236208630) Thanks [@crobinson42](https://github.com/crobinson42)! - Set `message.retries` on every message, and make a decode failure follow `onError` and `maxDeliveries` when you pass `decode`.
  
  `retries` counts the `{ retryInMs }` replacements before an entry. The replacement's delayed member id becomes `<uuid>.<retries>` when the count is above 0, and the promote script writes a `retries` field to the entry. An entry with 0 retries has no field, so it is byte for byte what 4.1 wrote. A missing or invalid field reads as 0. A 4.1 or earlier process promotes a replacement without the field, so the count restarts at 0 for that entry and nothing is lost.
  
  Passing `decode`, even `JSON.parse`, opts into retry semantics. A decode error counts as a handler throw: the handler is not called, `onError` picks the disposition, and the entry is delivered again until `maxDeliveries`. At the ceiling the queue logs `queue: deliveries exhausted` and parks `{ reason: 'decode-failed', raw }` (`{ reason: 'decode-failed', sensitive: true }` for a sensitive entry) with `attempts`, then acks. `'unlimited'` never parks. Before, a custom `decode` that threw acked and parked the entry at once, so a wrong key lost every entry the subscriber read. The default `decode` still parks and acks at once. Set `onError: 'drop'` to keep the old first-failure ack, without the park.
  
  This release requires `@hexok/queue` 2.1.0 for the `retries` type. Changesets raises that range in this release.
  
  A decode failure of an entry that is not sensitive now logs `queue: decode failed` with what `decode` threw as `cause`, so a thrown value that is not an `Error` stays visible.

### Patch Changes

- Updated dependencies [[`6696a99`](https://github.com/crobinson42/hexok/commit/6696a99f8e8ae4cf357bb65202f9edc0d4a3b9be)]:
  - @hexok/queue@2.1.0

## 4.1.0

### Minor Changes

- [#90](https://github.com/crobinson42/hexok/pull/90) [`5079b7e`](https://github.com/crobinson42/hexok/commit/5079b7e81587476da5713be058a5da827ee00e7f) Thanks [@crobinson42](https://github.com/crobinson42)! - `maintain({ dropIdleGroups })` no longer destroys a group that has an unread entry. It destroyed any group with no consumers and nothing pending. Since 4.0 removes idle consumers after an hour, a group whose workers were down lost its backlog. It now destroys a group only when no entry follows its last-delivered id, and the check and the destroy run in one script. The report lists a kept group in `skipped` with the new reason `unread-entries` and an optional `group`, in a dry run too. A `never-delivered` skip carries `group` too. Code that switches on `RedisQueueMaintainSkipReason` must handle the new member, which is why this is a minor. A role that runs `maintain({ dropIdleGroups })` under a restricted user needs `+xrange`.
  
  The README now says that `maintain({ retentionMs })` trims past unfinished entries, so it breaks the `keepUnfinishedFor` promise.

## 4.0.2

### Patch Changes

- [#88](https://github.com/crobinson42/hexok/pull/88) [`48559a7`](https://github.com/crobinson42/hexok/commit/48559a7976ae412383323fe631f516e7065b43fc) Thanks [@crobinson42](https://github.com/crobinson42)! - A `{ retryInMs }` result leaves the original entry pending when Redis cannot store its replacement. The retry script used to acknowledge the entry before the write, so a failed write lost the retry.

## 4.0.1

### Patch Changes

- [#86](https://github.com/crobinson42/hexok/pull/86) [`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b) Thanks [@crobinson42](https://github.com/crobinson42)! - Recovers after a Redis failover that leaves the connection to the old primary open. A publish that a replica refuses is sent to the new primary, and the doorbell follows it. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
- Updated dependencies [[`691dbe9`](https://github.com/crobinson42/hexok/commit/691dbe93ccc9d1080f1c539bcc64d2480b29956b)]:
  - @hexok/ioredis-lifecycle@1.5.0

## 4.0.0

### Major Changes

- [#83](https://github.com/crobinson42/hexok/pull/83) [`bfad57a`](https://github.com/crobinson42/hexok/commit/bfad57a28e4c30710856a1ae65f6b0ad16b259af) Thanks [@crobinson42](https://github.com/crobinson42)! - A message is no longer deleted before every group finished it. 3.x kept about 10,000 entries a topic for one day, and deleted older ones whether or not a group had read them.
  
  `keepUnfinishedFor` is required: `{ days: 7 }`, `{ hours: 2 }`, or `'forever'`. It says how long a message waits for every group to finish it. It takes effect in a process that publishes. Redis keeps it for the topic, and subscribers follow it. A message removed after that is logged, with the groups that were behind.
  
  - Finished messages are removed for you, after a day or about 10,000.
  - `retentionMs` and `trim` are removed, and passing one throws.
  - `maxLen` has no default. Set it to cap a topic. At the cap, each publish deletes the oldest entries, and the queue logs an error when they are not finished.
  - The queue warns when 10,000 or more messages wait on a topic.
  - A subscribed queue removes its own consumers that were idle for an hour and own nothing, so no cron needs `maintain()`.
  - A publish sends one command instead of two. Cleanup runs once a minute and every 1,000 publishes.
  
  A restricted Redis user needs `+hget +hset +zremrangebyscore`, and one that only publishes needs the rules of the cleanup script. Without them, messages are still delivered, but nothing is removed and an error is logged.
  
  Deploy in any order. Until the last 3.x process on a topic is gone, its 3.x limits still apply there. Let a backlog drain before a rollback to 3.x. The README has the upgrade steps.

## 3.1.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

### Patch Changes

- [#81](https://github.com/crobinson42/hexok/pull/81) [`c7437f6`](https://github.com/crobinson42/hexok/commit/c7437f61ec2a6a4ebd14a304f405f9750b1c75fc) Thanks [@crobinson42](https://github.com/crobinson42)! - The queue recovers on its own from a connection that stops answering without closing. It used to wait for the operating system, up to about 15 minutes on Linux. The commands connection is replaced after 30 seconds without an answer, and the doorbell after `blockMs` plus 10 seconds.
  
  The doorbell now also ignores `blockingTimeout` and `socketTimeout` from the `redis` options, as it already did `commandTimeout`. A `socketTimeout` at or below `blockMs` used to make it reconnect on every idle read. No timeout you set needs to allow for `blockMs`.
- Updated dependencies [[`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267), [`2c72e65`](https://github.com/crobinson42/hexok/commit/2c72e657720653e3fbf23894d9b35b827c5a09cd)]:
  - @hexok/ioredis-lifecycle@1.4.0

## 3.0.2

### Patch Changes

- [#79](https://github.com/crobinson42/hexok/pull/79) [`7720757`](https://github.com/crobinson42/hexok/commit/7720757b3b24ef95d5894c10779361bc903cd1bf) Thanks [@crobinson42](https://github.com/crobinson42)! - Docs: delivery is at least once only while the entry is in the stream, and `maintain()`'s `dryRun` defaults to true.

- [#78](https://github.com/crobinson42/hexok/pull/78) [`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9) Thanks [@crobinson42](https://github.com/crobinson42)! - An invalid Redis URL no longer puts the URL and its password on the error from `start()`. Fixed in `@hexok/ioredis-lifecycle`.
- Updated dependencies [[`57273a3`](https://github.com/crobinson42/hexok/commit/57273a3f2027bac7c7f0df9d28e117958c3c72c9)]:
  - @hexok/ioredis-lifecycle@1.3.0

## 3.0.1

### Patch Changes

- [`e11281f`](https://github.com/crobinson42/hexok/commit/e11281f8f358ce16441f6fd36180b9463470c12a) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says that with AOF on, the `default` user needs command and key rules, even when it is off. Redis checks each `MULTI`/`EXEC` in the AOF against that user on restart. Without the rules it drops the writes of the promote and retry scripts since the last rewrite.

## 3.0.0

### Major Changes

- [#73](https://github.com/crobinson42/hexok/pull/73) [`8278147`](https://github.com/crobinson42/hexok/commit/82781473fd4305dde03b04218de682cd2e72ded1) Thanks [@crobinson42](https://github.com/crobinson42)! - Upgrade: add `+xread +xrevrange` to the queue's ACL user before you deploy, or `subscribe()` fails with `NOPERM`. Check alert rules that match `group` on the promote script and back-pressure logs, or `topic` and `group` on blocking connection errors.
  
  A queue reads every subscription over two connections, however many subscriptions it has. One blocking doorbell connection runs `XREAD BLOCK blockMs` on every subscribed stream. When a stream gains entries, the subscriptions on that topic read with `XREADGROUP` without `BLOCK` on the commands connection. Groups, consumers, the heartbeat, `XAUTOCLAIM`, `maxDeliveries`, and quarantine stay per subscription.
  
  - A delivery takes one more round trip. Each subscription also reads every `visibilityMs / 2`, which catches an entry the doorbell missed.
  - One promote script now runs every `promoteMs` for every subscribed topic, not once per subscription. A key of the wrong type fails only its own topic.
  - The doorbell connection drops `commandTimeout`, because ioredis applies it to blocking reads. Group reads now run on the commands connection and keep it.
  - `subscribe()` reads the stream's newest id with `XREVRANGE` when the topic is new to the queue. The doorbell runs `XREAD` and `XREVRANGE`.
  - Logs change. A doorbell connection error carries `adapter` and `connection: 'blocking'`, without `topic` or `group`. A failed `XREADGROUP` logs `connection: 'commands'`. The back-pressure log carries `topic` and no `group`. A failed promote script carries `topic` when one topic's keys failed, and neither `topic` nor `group` when the whole script failed.

## 2.1.0

### Minor Changes

- [#71](https://github.com/crobinson42/hexok/pull/71) [`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed) Thanks [@crobinson42](https://github.com/crobinson42)! - `redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.

### Patch Changes

- Updated dependencies [[`27ac43d`](https://github.com/crobinson42/hexok/commit/27ac43d2b57ec01616e2b3d733cc105e048ccbed)]:
  - @hexok/ioredis-lifecycle@1.2.0

## 2.0.3

### Patch Changes

- [#59](https://github.com/crobinson42/hexok/pull/59) [`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47) Thanks [@crobinson42](https://github.com/crobinson42)! - A failed publish no longer exposes the payload in its error. A message that is not `sensitive` had it in `command.args`. When Redis does not know `XADD`, such as after `rename-command`, the error message also quoted it, even for a `sensitive` message. The error keeps `command.name` when the message is not `sensitive`, and each argument is `[REDACTED]`. A failed publish still parks the payload of a message that is not `sensitive`, but the parked error no longer quotes it.
  
  Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
- Updated dependencies [[`5e4b7b8`](https://github.com/crobinson42/hexok/commit/5e4b7b8ffa68dbedcc7070c1cff1005a033f8c47)]:
  - @hexok/ioredis-lifecycle@1.1.0

## 2.0.2

### Patch Changes

- [#57](https://github.com/crobinson42/hexok/pull/57) [`67a0c69`](https://github.com/crobinson42/hexok/commit/67a0c699a7a62051edb8603ff0b0cd8c151020d8) Thanks [@crobinson42](https://github.com/crobinson42)! - The README compares encrypting around `publish` and the handler with encrypting in `encode` and `decode`. It says what a wrong key does in each, and that a replacement retry payload needs encrypting too.

## 2.0.1

### Patch Changes

- [#55](https://github.com/crobinson42/hexok/pull/55) [`546a3f6`](https://github.com/crobinson42/hexok/commit/546a3f654ad42e165b5e901e8456ab36b882a84b) Thanks [@crobinson42](https://github.com/crobinson42)! - `maintain({ dryRun: false, retentionMs })` lists a topic in `trimmed` only when the trim removed entries. It used to list any topic whose first entry was old enough, even when the approximate trim removed nothing. The README says that age trims are approximate, how long a `sensitive` payload stays in Redis, and how to encrypt it with `encode` and `decode`.

## 2.0.0

### Major Changes

- [#23](https://github.com/crobinson42/hexok/pull/23) [`8f45f44`](https://github.com/crobinson42/hexok/commit/8f45f4450ae01cc9ac376d5ddf026cfa458be2bf) Thanks [@crobinson42](https://github.com/crobinson42)! - Supports the new `@hexok/queue` options. A delayed publish goes to the sorted set `<delayedPrefix><topic>`, due on the Redis clock, and every subscription moves due entries into its stream every `promoteMs`, at most 1,000 a run and never past 90% of `maxLen`. A `{ retryInMs }` result acks the entry and adds its replacement in one script. The replacement names its group, and every other group on the topic acks it without calling its handler. A subscription logs an error after promote runs have found the stream at its mark for a minute. `concurrency` runs that many handlers at once from a slot pool that the read loop and `XAUTOCLAIM` share, and a read or claim asks only for free slots. `XAUTOCLAIM` keeps its cursor between runs and claims again while a full batch comes back. The documented ACL line adds `~hexok:queue-delayed:*` and `+zadd +zrangebyscore +zrem +xlen`. Update the ACL user before you deploy.

### Patch Changes

- Updated dependencies [[`8f45f44`](https://github.com/crobinson42/hexok/commit/8f45f4450ae01cc9ac376d5ddf026cfa458be2bf)]:
  - @hexok/queue@2.0.0

## 1.1.3

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

## 1.1.2

### Patch Changes

- [#16](https://github.com/crobinson42/hexok/pull/16) [`8d1ef8d`](https://github.com/crobinson42/hexok/commit/8d1ef8d2b206461a65b27af4f73ce73d0cca27ca) Thanks [@crobinson42](https://github.com/crobinson42)! - The default decode throws `queue: entry is not JSON` or `broadcast: message is not JSON` and does not quote the text. A malformed entry no longer puts the start of its contents into the log.

## 1.1.1

### Patch Changes

- [#14](https://github.com/crobinson42/hexok/pull/14) [`3f3a281`](https://github.com/crobinson42/hexok/commit/3f3a281ced7875fbb388c565b3618bdaea3c0002) Thanks [@crobinson42](https://github.com/crobinson42)! - `keptConsumers` holds the newest 1,000 consumers, so a long-running process no longer grows the list without limit. Each kept consumer is still logged at `warn`.

## 1.1.0

### Minor Changes

- [#12](https://github.com/crobinson42/hexok/pull/12) [`2de33a6`](https://github.com/crobinson42/hexok/commit/2de33a62278314cc4ff9edb60b5042ba0e858335) Thanks [@crobinson42](https://github.com/crobinson42)! - Consumers no longer trim. A queue that only subscribes to a topic never trims that stream, so a consumer no longer deletes entries, read or not, under its own `retentionMs`. A publisher still trims the topics it published to, after each publish and every minute. A stream with no running publisher is not age-trimmed. `RedisQueueConfig` takes `trim`, either `'published'`, the default, or `false`, which never age-trims. `MAXLEN ~` on `XADD` applies either way.

- [#12](https://github.com/crobinson42/hexok/pull/12) [`09fce0b`](https://github.com/crobinson42/hexok/commit/09fce0b01aa6da0eb72a7c37006d9ddeb666f8fb) Thanks [@crobinson42](https://github.com/crobinson42)! - `stop()` and `unsubscribe()` log a `warn` for each consumer they keep, with `topic`, `group`, `consumer`, and `reason`. The reason is `inflight`, `not_ready`, `pending`, or `timeout`. `RedisQueue.keptConsumers` lists the consumers kept since the last `start()`. A consumer kept with a pending entry, and one left when `stop()` timed out, were silent before. The existing `unsubscribe()` timeout warning gains `consumer` and `reason`.

- [#12](https://github.com/crobinson42/hexok/pull/12) [`1b090a6`](https://github.com/crobinson42/hexok/commit/1b090a6e9134a85f9c54dfbdce2d490f688ee2a0) Thanks [@crobinson42](https://github.com/crobinson42)! - `maintain()` takes `retentionMs` and trims only when it is given. It no longer uses the instance's `retentionMs`, which let one process shorten streams other services publish with longer retention. A `maintain()` that relied on the old trim must now pass `retentionMs`. Without it, `report.trimmed` is empty.

### Patch Changes

- [#12](https://github.com/crobinson42/hexok/pull/12) [`b8b63ba`](https://github.com/crobinson42/hexok/commit/b8b63ba5c47212e8602d474a85b399cdb18ed808) Thanks [@crobinson42](https://github.com/crobinson42)! - An age trim runs under the lifecycle operation `trim`, not `publish`.

- [#12](https://github.com/crobinson42/hexok/pull/12) [`708ed04`](https://github.com/crobinson42/hexok/commit/708ed046a9749a0f5fae8ba50e919426add5850f) Thanks [@crobinson42](https://github.com/crobinson42)! - The README documents a least-privilege Redis ACL line, listing every command the adapter sends, the commands inside its Lua scripts, and the `INFO` and `CLIENT SETINFO` that ioredis sends.

## 1.0.0

### Major Changes

- [`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5) Thanks [@crobinson42](https://github.com/crobinson42)! - Require `ioredis` 6. Connections negotiate RESP3 and keep v5 reply shapes. `@hexok/ioredis-lifecycle` no longer accepts `ioredis` 5.

- [`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985) Thanks [@crobinson42](https://github.com/crobinson42)! - `subscribe` requires `maxDeliveries`. A positive integer runs the handler at most that many times. `'unlimited'` keeps retrying. A retry at the ceiling is acknowledged. The Redis adapter reads the pending delivery count and parks a give-up when a sink is set. A give-up is `source: 'queue'`, `operation: 'deliver'`, subject `topic:id`, and error `queue: deliveries exhausted`. Quarantine has no replay method. A republish is a new entry.

### Patch Changes

- Updated dependencies [[`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5), [`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - @hexok/ioredis-lifecycle@1.0.0
  - @hexok/queue@1.0.0
  - hexok@2.2.2

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`f5a86de`](https://github.com/crobinson42/hexok/commit/f5a86de8b3429f27d192e933417416394b679bbe) Thanks [@crobinson42](https://github.com/crobinson42)! - `RedisQueue.start()` waits for the commands client to be ready, and `stop()` clears every timer and is bounded even when Redis is unreachable, so the process can exit. `publish` takes `{ sensitive }` and keeps a sensitive payload out of quarantine, logs, and the thrown error. Connection errors from every client go to the logger.

- [#9](https://github.com/crobinson42/hexok/pull/9) [`32fbd4c`](https://github.com/crobinson42/hexok/commit/32fbd4c5f191199e0bf890bd8093736b8aded812) Thanks [@crobinson42](https://github.com/crobinson42)! - `RedisQueue` runs on `@hexok/ioredis-lifecycle`. It has the same lifecycle, error codes, and log fields as the other Redis adapters.

  - `stop()` finishes within `stopTimeoutMs`, which defaults to 10000. A handler still running is no longer waited for. It keeps running until the process exits, and its entry is not acked, so another consumer delivers it again after `visibilityMs`.
  - `startTimeoutMs` makes `start()` reject with `StartTimeout` when Redis is not ready in time. It is unset by default, so `start()` waits.
  - A command queued during an outage rejects with `StoppedBeforeReply` on `stop()`. Before, it never settled.
  - A handler that finishes while `stop()` or `unsubscribe()` waits is acked, so a deploy no longer redelivers every message in flight.
  - Every entry of a read batch is in the heartbeat until it settles. Before, entries waiting behind a slow handler were reclaimed and handled twice, by the same subscription too.
  - On Redis 6.2, recovery no longer stops for good at a pending entry deleted from the stream. That entry is acked.
  - `maintain()` measures stream idleness on the Redis clock, not on this process's clock.
  - A consumer that owns pending entries is kept on `unsubscribe()` and `stop()`. Before, it was deleted, and its entries were lost. `maintain()` checks a consumer, group, or stream again in one Lua script before it removes it.
  - A `publish()` cut short by `stop()` is parked with `outcome: 'unknown'` in its context, since Redis may have stored it.
  - `LifecycleError` and the `LifecycleState` type are exported from this package. `LogSink` is the lifecycle's type.
  - `state` returns the lifecycle state, such as `ready`, to gate traffic during startup and shutdown.

  Upgrade notes:

  - Errors are a `LifecycleError` with a `code`. Branch on `code`, not on the message. The old message `queue: start() was not called` is gone.
  - `publish()`, `subscribe()`, and `maintain()` while `start()` is pending reject with `Starting`. Before, `start()` resolved at once. Await `start()` first.
  - `stop()` waited up to `visibilityMs` for handlers, then sent an unbounded `QUIT`. It now takes at most `stopTimeoutMs` in all, 10 seconds by default.
  - `unsubscribe()` now waits up to `stopTimeoutMs` for its subscription's handlers. Before, it returned without waiting. A handler that calls `unsubscribe()` on its own subscription, or `stop()`, is not waited for.
  - Log fields are `{ adapter: 'queue', connection, topic, group }`, with `id` for an entry and `code` for a lifecycle error. A handler or decode failure has no `connection`. Before, they were `{ topic }`, `{ topic, group }`, or `{ topic, id }`. A background command that `stop()` cut short is logged at `warn`. `unsubscribe()` logs at `warn` when it stops waiting for handlers and leaves the consumer for `maintain()`.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`e1f8069`](https://github.com/crobinson42/hexok/commit/e1f806987c22120e74d66c8f1d38e7a7dbffaa6e), [`a2ef655`](https://github.com/crobinson42/hexok/commit/a2ef655e3219fc91ae783f8f662107359e1bc253), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
  - @hexok/ioredis-lifecycle@0.1.0
  - @hexok/queue@0.2.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`dbf1516`](https://github.com/crobinson42/hexok/commit/dbf1516e1551af5d593070eb40757238b20b85d9) Thanks [@crobinson42](https://github.com/crobinson42)! - Add a quarantine port for a failed outbound attempt, and optional park hooks on the email, SMS, and Redis queue adapters.

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/queue-redis.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6), [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8)]:
  - hexok@2.2.0
  - @hexok/queue@0.1.0
