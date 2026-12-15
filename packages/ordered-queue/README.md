# @hexok/ordered-queue

Ordered work per topic, consumer group, and key. Install with `npm i @hexok/ordered-queue`. A Redis adapter is `@hexok/ordered-queue-redis`.

```ts
import type { OrderedQueue } from '@hexok/ordered-queue';

async function provision(queue: OrderedQueue) {
  return queue.registerGroup('locations', {
    consumerGroup: 'search',
    maxDeliveries: 5,
  });
}

await queue.publish('locations', change, { orderingKey: change.locationId });

await queue.subscribe<LocationChange>('locations', {
  consumerGroup: 'search',
  concurrency: 8,
  async handler({ payload, signal }) {
    await projectLocation(payload, { signal });
  },
});
```

## Groups

Register each group before publishing. `registerGroup` returns a generation id. The same registration returns the same id. A different positive integer `maxDeliveries` conflicts with the stored one. `publish` rejects with `NoConsumerGroups` when no group exists. It resolves a broker id for the JSON payload. A group receives every publish accepted after its registration, even while offline. It gets no earlier history.

`subscribe` requires a registered group. Workers in the same group divide the work. Two groups progress independently. `concurrency` defaults to 1 per subscription. `unsubscribe(topic, { consumerGroup })` drains this local subscription. It keeps the group. To retire a group, pause publishes, drain it, stop its workers, and call `removeGroup(topic, { consumerGroup, generation })`. A busy or changed group rejects.

## Order

Only the oldest unresolved entry for a key in a group gets a valid lease. Other keys can run in parallel. Order is broker acceptance order. Await the first publish before the second when their order matters. The producer owns ordering across publishers.

`void` and `'ack'` advance one entry. A throw, an invalid result, or `'retry'` retries the same entry after 1 second, doubling up to 30 seconds. `{ retryInMs }` sets the delay instead, from 0 through 2,147,483,647 ms, rounded up. It keeps the original id, payload, and position. `deliveries` counts handoffs, including crashes, starting at 1. A failure or lease expiry at the limit blocks this key in this group. A decode failure blocks immediately.

Delivery is at least once while the broker retains the work. A worker can continue after losing its lease. Stop work when `signal` aborts. The broker rejects a stale acknowledgement. It cannot undo an external write. Deduplicate with a stable application event id and check the expected revision in the same transaction as the change. Retrying a publish whose outcome is unknown can create another entry.

## Resolve a block

```ts
const page = await queue.blocked('locations', { consumerGroup: 'search' });
const item = await selectAfterInvestigation(page.items);
await queue.resolve('locations', {
  consumerGroup: item.consumerGroup,
  orderingKey: item.orderingKey,
  token: item.token,
  action: 'retry',
});
```

Pass `page.cursor` to `blocked` while present. Pages are a live view. Each item has the key, group, broker id, reason, block time, deliveries, and token. `retry` starts a fresh delivery budget on the same entry. `skip` deliberately advances this group past it. The application owns authorization and the audit record. A token belongs to one block only. Refresh after `StaleResolution` or a lost reply. Match portable errors with `OrderedQueueError.is(error)` and `error.code`.
