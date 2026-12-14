---
"@hexok/queue-redis": major
---

A message is no longer deleted before every group finished it. 3.x kept about 10,000 entries a topic for one day, and deleted older ones whether or not a group had read them.

`keepUnfinishedFor` is required: `{ days: 7 }`, `{ hours: 2 }`, or `'forever'`. It says how long a message waits for every group to finish it. It takes effect in a process that publishes. Redis keeps it for the topic, and subscribers follow it. A message removed after that is logged, with the groups that were behind.

- Finished messages are removed for you, after a day or about 10,000.
- `retentionMs` and `trim` are removed, and passing one throws.
- `maxLen` has no default. Set it to cap a topic. At the cap, each publish deletes the oldest entries, and the queue logs an error when they are not finished.
- The queue warns when 10,000 or more messages wait on a topic.
- A subscribed queue removes its own consumers that were idle for an hour and own nothing, so no cron needs `maintain()`.
- A publish sends one command instead of two. Cleanup runs once a minute and every 1,000 publishes.

A restricted Redis user needs `+hget +hset +zremrangebyscore`, and one that only publishes needs the rules of the cleanup script. Without them, messages are still delivered, but nothing is removed and an error is logged.

Deploy in any order. Until the last 3.x process on a topic is gone, its 3.x limits still apply there. Let a backlog drain before a rollback to 3.x. The README has the upgrade steps.
