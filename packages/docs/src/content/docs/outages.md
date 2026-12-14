---
title: What happens in an outage
description: How the Redis adapters recover from an outage, a silent network, and a failover, and how to turn each default off.
---

The Redis adapters recover on their own. A lost connection does not stop a process, and no option is needed to get it back. This page covers `@hexok/queue-redis`, `@hexok/broadcast-redis`, `@hexok/auth-redis`, and `@hexok/schedule-coordinator-redis`. All four open their connections through [`@hexok/ioredis-lifecycle`](/hexok/packages/ioredis-lifecycle/), so they behave the same.

## What recovers

| What happens | What the adapter does |
| --- | --- |
| Redis is down when the process starts | `start()` waits and logs each failed attempt. |
| Redis goes down later, or the connection closes | It reconnects for as long as it takes, with about 5 seconds at most between attempts. Commands wait and then run. |
| The network drops the connection without closing it | A command that gets no answer for 30 seconds replaces the connection and is sent again. |
| A failover turns the server into a read-only replica, and the connection stays open | It reconnects when Redis refuses a write, or within 30 seconds when nothing writes. |

After a reconnect, the queue reads again and broadcast subscribes again. The application does nothing.

`state` stays `ready` through all of this. It says whether the adapter accepts calls, not whether Redis answers.

## What can be lost or repeated

- Broadcast messages sent while a subscriber is disconnected are lost. After a failover that leaves the connection open, that includes messages sent through the new primary until the adapter reconnects. Use a queue for work that must arrive.
- Redis copies writes to its replicas after it answers. A write made just before a failover can be missing on the new primary.
- Redis can run a command just before the connection is lost. The command is then sent again, so a queue message can be published twice. Queue handlers must be safe to run twice.

## Failover needs an address that moves

An adapter reconnects to the address you gave it. That address must lead to the new primary, as a DNS name or a proxy does. While it still leads to a replica, writes reject with `READONLY` and the adapter tries again at most every 5 seconds.

## Turn a default off

`startTimeoutMs` is an option of each adapter. The rest are ioredis options. Pass them in the adapter's `redis` option, as `{ url, options }` or as plain ioredis options.

| To get | Set |
| --- | --- |
| `start()` fails when Redis is not ready in time | `startTimeoutMs: 10_000` |
| Commands fail during an outage instead of waiting | `maxRetriesPerRequest: 1`, or `enableOfflineQueue: false` to fail at once |
| No replacement of a silent connection | `socketTimeout: undefined` |
| No reconnect after a failover | `reconnectOnError: null` |
| No reconnect at all | `retryStrategy: () => null` |

```ts
const queue = new RedisQueue({
  redis: {
    url: process.env.REDIS_URL,
    options: { maxRetriesPerRequest: 1 },
  },
  keepUnfinishedFor: { days: 7 },
});
```

With `retryStrategy: () => null`, a lost connection stays closed. The adapter logs it at `error`, and its commands fail until you call `stop()` and `start()`.

The queue's blocking connection always sets its own `socketTimeout`, because it waits longer than a normal command.

## Email and SMS

The email and SMS adapters hold no connection. Each send is its own HTTP request. An outage fails that send and nothing needs to reconnect. Each adapter's page says what it retries.
