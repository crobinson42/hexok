# Ordered queue: port and Redis adapter

Initial implementation, 2026-12-14. The [port](../../packages/ordered-queue/README.md) and [Redis adapter](../../packages/ordered-queue-redis/README.md) describe the public contract and configuration.

## The promise

For one **topic, consumer group, and ordering key**, the broker grants work on the oldest unresolved message only. It advances after a successful acknowledgement or an explicit operator skip. A retry, crash, or lost lease never advances it.

Order is the order in which the broker accepts publishes. It is not wall-clock time, the order in which two producers called `publish`, or the order of commits in another database. Wait for A's publish before publishing B when their relative order matters. An outbox with several publishers must preserve that order too.

For example, publish `create(X)`, `update(X)`, and `create(Y)` to `locations`. Both `search` and `billing` were registered before the first publish.

| Group | X | Y |
| --- | --- | --- |
| `search` | `create` fails twice. `update` waits, even on a different worker. | `create` can run while X waits. |
| `billing` | `create` succeeds, then `update` runs. | `create` can run before or after X. |

This is at-least-once delivery while the broker retains the data. Only one lease is valid at a time for a group's key. A paused worker can resume after losing its lease. Redis can reject its late ack but cannot cancel an external write. A handler must tolerate duplicates. For ordered database effects, check the expected aggregate revision and record the event id in the same transaction as the change. A full snapshot can instead replace an older revision atomically.

## Packages

- `@hexok/ordered-queue` defines `OrderedQueue extends Port('OrderedQueue')`, its message, handler, group and resolution types, and portable errors. It depends on `hexok`.
- `@hexok/ordered-queue-redis` implements `RedisOrderedQueue extends Adapter(OrderedQueue)`. It uses `@hexok/ioredis-lifecycle` and `ioredis` 6. Reuse `@hexok/test-redis` in tests.

Keep this port distinct from `Queue`. Its ordering key is required. A retry keeps the same entry and budget. Exhaustion keeps the head. A `Queue` replacement starts at delivery 1 and a give-up acknowledges the entry. A lock around an ordinary handler cannot tell whether an earlier message is waiting for retry.

## Application code

```ts
const queue = new RedisOrderedQueue({ redis: redisUrl });
await queue.start();

// Provision each group before it needs to receive messages. No worker has to be online.
await queue.registerGroup('locations', {
  consumerGroup: 'search',
  maxDeliveries: 5,
});
await queue.registerGroup('locations', {
  consumerGroup: 'billing',
  maxDeliveries: 10,
});

// Producer
await queue.publish('locations', change, { orderingKey: change.locationId });

// Worker. Every replica uses the same group name.
await queue.subscribe<LocationChange>('locations', {
  consumerGroup: 'search',
  concurrency: 8,
  async handler({ payload, signal }) {
    await projectLocation(payload, { eventId: payload.eventId, signal });
  },
});
```

Provisioning, publishing, and consuming can run in separate processes. Use cases depend on the port. `start`, `stop`, and connection settings belong to the adapter.

### Group lifetime

- `registerGroup(topic, { consumerGroup, maxDeliveries })` creates a durable group and returns its opaque generation id. Repeating the same registration returns the same id. Reject a conflicting policy. A positive integer counts handoffs, including crashes. Store it once so replicas cannot disagree.
- A group receives every publish accepted **after registration**. It starts with no history, even if another group has a backlog. A concurrent registration and publish have one broker-defined order. A publisher with no registered group gets `NoConsumerGroups`, never a successful discard.
- `subscribe` requires a registered group. A typo cannot silently create an empty subscription. `concurrency` defaults to 1 and limits this subscription only. More slots or replicas allow more distinct keys to run. Duplicate local subscriptions reject.
- `unsubscribe(topic, { consumerGroup })` drains local work. It does not delete progress or stop future publishes to the group. `stop()` does the same for every local subscription.
- `removeGroup(topic, { consumerGroup, generation })` rejects if the generation changed or any work remains, including leased, delayed, or blocked work. Pause publishes, drain, stop workers, then remove. A new registration gets a new generation. Old workers must terminate that subscription if its generation disappears.

This trades one provisioning call for a precise answer to “who receives the message?” Deploy the registrations before producers. For a new projection that needs history, the application owns backfill and the cutover revision.

### Messages and retries

`publish(topic, payload, { orderingKey })` resolves a broker id. Require a nonempty key and a JSON payload. Validate before writing. The same accepted entry has the same id and payload for every group and retry. A repeated publish can create another entry. Carry a stable application event id for deduplication across ambiguous publish outcomes.

```ts
interface OrderedMessage<T> {
  readonly id: string;
  readonly topic: string;
  readonly orderingKey: string;
  readonly payload: T;
  readonly deliveries: number;
  readonly signal: AbortSignal;
}

type OrderedResult = void | 'ack' | 'retry' | { readonly retryInMs: number };
type OrderedHandler<T> = (message: OrderedMessage<T>) => Promise<OrderedResult>;
```

| Outcome | Effect on this group's key |
| --- | --- |
| `void` or `'ack'` | Advance one message, including on the last allowed handoff. |
| Throw or `'retry'` | Retry the same head after backoff. Start at 1 second and double up to 30 seconds. |
| `{ retryInMs }` | Wait at least that many milliseconds. Keep the head, id, payload, and delivery count. Release the worker slot. |
| Invalid result or delay | Log and treat as a throw. Never interpret it as success. |
| Lease expires | The same head can be claimed again. The lost handoff counts. |
| Failure or lease expiry at the limit | Block the key for this group. Do not grant another handoff. |
| Payload cannot be decoded | Block immediately. Never pass a newer message over the bad one. |

No automatic skip, handler `'drop'`, delayed initial publish, payload replacement, or replay from a timestamp in v1. Each would need an additional ordering rule.

### Resolving a block

```ts
const page = await queue.blocked('locations', { consumerGroup: 'search' });
for (const item of page.items) {
  // Show the metadata to an operator. Decide on one item at a time.
  console.log(item.orderingKey, item.id, item.reason, item.deliveries);
}

// After fixing the cause, use the token from the selected item.
const selected = await selectBlockedMessage(page.items);
await queue.resolve('locations', {
  consumerGroup: 'search',
  orderingKey: selected.orderingKey,
  token: selected.token,
  action: 'retry',
});
```

`blocked` returns a bounded page with a continuation cursor. Each item names the group, key, message id, reason, block time, delivery count, and an opaque token. No payload or raw exception. Pages are a live view. Refresh after changes.

- `retry` makes that message eligible now with a fresh delivery budget. It keeps its position and id.
- `skip` deliberately discards this group's claim to that message and advances one position. The application decides who may skip and records the reason. Another group's copy is unaffected.
- A token identifies one block occurrence. Check it together with the group generation, key, and head. A second resolution, a stale screen, or a retry that blocks again yields `StaleResolution` for the old token. After a lost reply, inspect the current block before acting.

## Redis design

Use Redis 6.2 or newer. Start with one commands connection and bounded Lua operations. No blocking connection, per-key timers, or distributed lock service. A **lane** is the sequence for one `(topic, orderingKey)`. A **head** is one group's position in that lane.

Schedule keys rather than messages. With a million messages for X followed by one for Y, the next idle worker can find Y without reading past a million entries. A single Redis Stream with `XREADGROUP` would require staging those entries. Fixed partitions would let a failed X block an unrelated Y in the same partition. A stream per key would still need a way to discover ready keys.

### Data layout

| Key per topic | Type | Contents |
| --- | --- | --- |
| `groups` | String | A bounded registry of group names, generations, and delivery limits. One `SET` replaces it together with its revision. |
| `data` | Hash | One metadata field per active lane and one immutable envelope field per outstanding message. |
| `due:<generation>` | Sorted set | One member per unfinished key in this group. Score is the next time to examine it, or `+inf` while blocked. |

Use a private versioned prefix, an encoded topic hash tag, and unambiguous field encodings. Supply every Redis key in `KEYS`. Keep payloads out of Lua JSON decoding. Encode lane offsets without losing integer precision. Offsets are private and can restart when an empty lane is deleted. They must never serve as lease or resolution tokens.

Lane metadata holds the tail offset and a bounded map of group generation to head. Each head has an offset, delivery count, and one state:

```text
ready(at) ── claim ──► leased(owner, expiresAt) ── ack ──► next head or empty
   ▲                          │
   └──── retry or expiry ─────┤
                              └── exhausted or bad payload ──► blocked(token, reason, time)
                                                                 │
                                  retry same head ◄──────────────┤
                                  skip to next head ◄────────────┘
```

The envelope is stored once. Groups that have caught up have no head. A stalled group retains data for its own keys but cannot hold up dispatch or cleanup for unrelated keys. A deep backlog of one key still occupies just one member in each affected schedule.

### Atomic operations

1. **Register or remove.** Change membership and its revision together. Compare the expected generation on removal and check its schedule is empty in the same script. Use nonrepeating generations and revisions, including after the last group is removed.
2. **Publish.** Read the registry snapshot to supply the schedule keys. The script compares the exact snapshot before any write. On mismatch refresh and retry only the rejected operation. Allocate the next lane offset. For each group without a head, point it at the new offset and schedule it now. Leave all existing heads untouched. Commit the envelope and updated lane metadata in **one final `HSET`**. Return the id only after that succeeds.
3. **Claim.** With a free local slot, find the earliest wake using `ZRANGE ... 0 0 WITHSCORES`. Check generation and the authoritative head. Repair stale index entries. An expired final attempt blocks instead of running again. Otherwise record a fresh lease token and increment deliveries before returning the envelope. Use Redis `TIME`. A retry in the future or a block consumes no slot.
4. **Renew or settle.** Match generation, lane, head, lease token, and an unexpired deadline in Redis. Reject a stale owner even if no other worker has claimed yet. Renew extends only this lease. Retry reschedules this head. Block records a fresh resolution token. Ack advances only the caller's head.
5. **Inspect or resolve.** Read blocked members by score `+inf` and verify the metadata. Resolve by comparing the exact block token in a script. A retry schedules the same head. A skip uses the same advance operation as ack.
6. **Advance and reclaim.** If more entries exist, schedule the successor at the current time, behind older due work. Otherwise remove the group's head and schedule member. Reclaim offset N only when no remaining head is at or before N. There are no gaps or historical joins, so one advance can release at most one envelope. Delete the lane metadata when its final group catches up.

No operation walks a backlog. Publishing and checking reclamation cost at most one pass over the registered groups, plus sorted-set operations. The Redis adapter rejects registrations beyond 32 groups per topic. No full topic scan in normal processing.

This layout puts one topic on one Redis primary. Adding workers raises handler capacity, not that primary's write capacity. Measure the cost of updating shared lane metadata as group count grows. Splitting a topic across Redis shards would require a new registration and publish protocol.

### Failure rules

Redis scripts exclude concurrent commands but do not roll back writes on errors. The `data` hash is authoritative. The schedule is an index. A live head must always have a schedule entry that wakes **no later** than its actual deadline.

- Validate arguments, key types, and generation before mutation. When bringing a deadline forward, write the earlier score first. When moving it back, commit the head first. Remove a schedule entry only after its head is gone. An early wake rechecks metadata and repairs its score. A wake with no head removes that stray member.
- A failed fan-out before the final `HSET` can leave early wakes but cannot expose a message to a subset of groups. On acknowledgement, commit progress before reclaiming bytes. A cleanup failure may leave unused bytes, never a missing live payload. Test repair of orphaned fields separately.
- Treat absent live payloads or unreadable metadata as corruption. Report them and stop advancement of the affected work. Never infer success from missing data. Keep failure handling bounded so an invalid key cannot monopolize the claim loop.
- A lost reply is an unknown outcome. Do not blindly resend a claim, publish, or resolution. Verify the ioredis reconnect configuration with a proxy. Generate unique lease tokens per grant. A stale completion must not renew, retry, block, or ack a later grant.
- Never expire or trim unfinished work automatically. Track pending keys, blocked keys, oldest overdue work, and retained bytes. Warn on growing backlogs. An offline group retains messages indefinitely. Redis needs capacity for that backlog and must not evict queue keys. Asynchronous failover can lose acknowledged writes or roll back progress. The adapter cannot promise ordering across a lost broker history.

### Worker loop and shutdown

Claim only for available slots. Start with one bounded poll per subscription, with jitter and a short idle backoff capped at 250 ms. Drain due work immediately while slots remain. Use the next due time to shorten the wait. Measure idle commands and publish-to-handler latency before adding a notification path.

Start with a 30-second lease. Renew active grants every third of the lease in bounded batches. Track a conservative local deadline from the request start using a monotonic clock. Do not dispatch a late claim reply. Abort the handler's signal on lost ownership or an unconfirmed renewal by the deadline. Never trust the local timer to authorize settlement.

Bound the lifetime of an attempt separately from the renewable lease. Otherwise a handler that never settles can renew forever. At the attempt deadline, abort its signal, log the timeout, stop renewing, and ignore its later result. Let the lease expire. Keep counting a still-running handler against local concurrency so repeated timeouts cannot start unbounded work. Test a permanently stuck worker alongside a healthy replica. Set the default attempt budget against real workloads before release.

On shutdown, stop claiming, renew while draining, then stop renewals and signal unfinished handlers when the shutdown budget expires. Never free a lease early while its old handler may still run. Use the existing lifecycle's stop budget and self-stop pattern. A handler that ignores cancellation can still run; application I/O needs deadlines.

## Integration events

For a workflow such as create, update, delete, subscribe one dispatcher to one group and route all three types inside it. A separate projection gets its own group. `IntegrationSubscriber` creates a group per handler and acknowledges unrelated types. Passing an ordering key alone would not serialize those handlers.

The [integration event helpers](../../packages/integration-events/README.md#ordered-delivery) leave the transport to the application. `prepareIntegrationEvent` bundles every version of one event in a single entry. `createIntegrationDispatcher` requires one handler or explicit ignore per type on the topic. It rejects an unexpected type or missing handler version, so the key stays in place. The producer supplies the ordering key explicitly.

## Build sequence and acceptance tests

1. **Port and reference model.** Specify registration, delivery, and resolution errors. Exercise a small deterministic model with generated publish, claim, expire, settle, and resolve histories. Assert that each group's completed positions form a prefix for each key, with explicit skips recorded in the model.
2. **Redis transitions.** Run the same histories against Redis 6.2 and 7.2. Race registration with publish, contend for one key from several clients, verify independent groups and late joins, and check cleanup after different groups advance at different speeds. Inject a failure between index writes and the data commit.
3. **Worker and lifecycle.** Test real processes, crash before ack, lost replies, lease expiry, late heartbeat, shutdown from inside a handler, restart, and primary failover. Verify that A, retry A, B stays in that order while another key progresses. An old attempt must fail to settle after recovery.
4. **Operations and release.** Race two operators and replay an old token after a second block. Measure hot-key fairness, cold-key latency, memory per retained message, large group counts, and Redis script duration. Verify ACLs, payload redaction, and bounded shutdown. Add both workspace references, READMEs, catalog rows, changesets, and run the five repository checks.

### Prototype evidence

An isolated Lua experiment on Redis 6.2.24 and 7.2.16 tested the shared lane and per-group schedule. Eight clients raced for one head. One acquired it. A second key advanced during a block, an independent group drained, and a later group saw only later publishes. Forced expiry rejected stale acknowledgements. A second block rejected the first token. The last ack cleared the data. A wrong-type schedule prevented a partial publish.

The adapter tests add generated histories against an independent FIFO model, registration races, process death, a partitioned worker, cancelled handlers, a caught-up replica failover, and competing resolutions. A local Redis 7.2.16 sizing check stored 1,000 messages with 512-character payloads on one key. With 1, 8, and 32 groups the data hash held 1,001 fields and occupied about 688, 689, and 691 KB respectively, excluding schedules and the registry. A second key was claimable while the first was leased in all three runs. These are local observations, not capacity guarantees.
