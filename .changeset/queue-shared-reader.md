---
"@hexok/queue-redis": minor
---

A queue reads every subscription over two connections, however many subscriptions it has. One blocking doorbell connection runs `XREAD BLOCK blockMs` on every subscribed stream. When a stream gains entries, the subscriptions on that topic read with `XREADGROUP` without `BLOCK` on the commands connection. Groups, consumers, the heartbeat, `XAUTOCLAIM`, `maxDeliveries`, and quarantine stay per subscription.

- A delivery takes one more round trip. Each subscription also reads every `visibilityMs / 2`, which catches an entry the doorbell missed.
- One promote script now runs every `promoteMs` for every subscribed topic, not once per subscription. A key of the wrong type fails only its own topic.
- The doorbell connection drops `commandTimeout`, because ioredis applies it to blocking reads. Group reads now run on the commands connection and keep it.
- `subscribe()` reads the stream's newest id with `XREVRANGE` when the topic is new to the queue. Add `+xread +xrevrange` to a least-privilege ACL user.
- Logs change. A doorbell connection error carries `adapter` and `connection: 'blocking'`, without `topic` or `group`. A failed `XREADGROUP` logs `connection: 'commands'`. The back-pressure log and a failed promote script carry `topic` and no `group`.
