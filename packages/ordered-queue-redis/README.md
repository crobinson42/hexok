# @hexok/ordered-queue-redis

Redis adapter for `@hexok/ordered-queue`. Install with `npm i @hexok/ordered-queue @hexok/ordered-queue-redis`. Requires Redis 6.2 or newer and `ioredis` 6.

```ts
import { RedisOrderedQueue } from '@hexok/ordered-queue-redis';

const queue = new RedisOrderedQueue({ redis: 'redis://127.0.0.1:6379' });
await queue.start();

await queue.registerGroup('locations', {
  consumerGroup: 'search',
  maxDeliveries: 5,
});
await queue.subscribe<LocationChange>('locations', {
  consumerGroup: 'search',
  concurrency: 8,
  async handler({ payload, signal }) {
    await projectLocation(payload, { signal });
  },
});
await queue.publish('locations', change, { orderingKey: change.locationId });

// At shutdown
await queue.stop();
```

## Delivery

Register up to 32 groups per topic before publishing. Each group gets every entry Redis accepts after registration. A publisher with no group gets `NoConsumerGroups`. A group can have many workers. Each worker must use the same topic, group, and key prefix. Group registration stores the delivery limit. A different limit rejects with `GroupConflict`.

Redis leases only the oldest unresolved message for each key in a group. A retry keeps its place. Other keys and groups can run. `concurrency` limits handlers in one subscription, default 1. A handler that returns `void` or `'ack'` advances the key. A throw or `'retry'` backs off from 1 second to 30 seconds. `{ retryInMs }` sets the delay and keeps the same delivery budget. A crash counts as a handoff. After the lease expires a worker can claim the same message again.

The last failed delivery blocks the key for that group. If the last worker crashed, the next claim detects exhaustion. A decode error blocks immediately. `blocked(topic, { consumerGroup, cursor? })` lists up to 100 blocks without payloads. Pass the returned cursor to get the next page. Refresh after changes. `resolve(topic, { consumerGroup, orderingKey, token, action })` consumes the token once. `'retry'` gives the head a new delivery budget. `'skip'` advances past it for this group only.

`unsubscribe` and `stop` keep the group and its backlog. `removeGroup(topic, { consumerGroup, generation })` removes an empty group only. Use the generation returned by `registerGroup`. After removal an old subscription cannot claim work for a new group of the same name.

## Storage and recovery

One connection polls a sorted set per group. Each unfinished key has one member, even if a million entries wait behind its head. A topic hash stores the JSON payload once and each group's position. Lua scripts use Redis time. Acknowledging an entry releases it after every group that received it advances. No automatic expiry or trimming removes unfinished work. An offline group or a blocked key can retain an unbounded backlog. Redis must have room for it and must not evict queue keys.

Each message and each active ordering key uses one hash field. A publish that crosses a multiple of 20,000 fields logs a warning with the topic and `atLeast`, a lower bound on the number of unfinished messages. Check `ZCARD` on a group's schedule for unfinished keys and `ZCOUNT` with both bounds `+inf` for blocks.

A worker renews leases every third of `leaseMs`. A stale worker cannot acknowledge, retry, or extend a newer lease. `signal` aborts if the worker loses ownership, exceeds `attemptTimeoutMs`, or runs past shutdown. A timed-out handler that keeps running still occupies its local slot. Stop work on cancellation and bound external calls. Make effects idempotent. Redis cannot undo a write that a stale handler makes outside Redis.

The adapter uses `@hexok/ioredis-lifecycle`. `start()` waits for Redis. `state` reports lifecycle state, not connection health. `stop()` stops polling and waits up to `stopTimeoutMs` in total. A handler that stops its own subscription is left for redelivery. A failed command can have an unknown outcome. The adapter disables automatic replay of unanswered commands. A repeated publish can create a duplicate. Carry an application event id. Asynchronous replication can lose writes at failover. Order and progress depend on the history Redis keeps.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `redis` | required | URL, ioredis options, or `{ url, options }` |
| `keyPrefix` | `hexok:ordered-queue:v1:` | Private namespace for the registry, hash and schedules |
| `leaseMs` | 30000 | Lifetime of an unrenewed grant |
| `attemptTimeoutMs` | 300000 | Time to allow a handler before aborting it and ending renewals |
| `stopTimeoutMs` | 10000 | Drain budget for `stop` and `unsubscribe` |
| `startTimeoutMs` | unset | Optional startup deadline |
| `logger` | console | Structural `LogSink`. Handler failures are logged without the payload or thrown value. |

## Redis ACL

```text
ACL SETUSER ordered on >CHANGE_ME resetchannels ~hexok:ordered-queue:v1:* -@all +get +set +hget +hset +hdel +hlen +zadd +zrem +zcard +zrange +zrevrange +time +eval +info +client|setinfo
```

Adjust the key pattern for `keyPrefix`. On Redis 7.0 omit `+client|setinfo`. With AOF, Redis checks the `default` user's permissions when it replays transactions, including scripts with several writes. The user needs the rules for those writes even if it is off.
