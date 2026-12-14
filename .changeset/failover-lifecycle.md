---
"@hexok/ioredis-lifecycle": minor
---

Clients follow the primary after a failover that leaves their connections open. Before, the old primary stayed connected as a read-only replica: writes failed with `READONLY` until the connection closed, reads returned old data, and pub/sub messages were lost with no error.

`openRedis` now sets a `reconnectOnError` that reconnects and sends a refused write again, at most once in 5 seconds. The lifecycle also asks Redis for its role every 30 seconds with `INFO`, and reconnects every client when the primary changed. Each reconnect is logged at `warn`. Your own `reconnectOnError` replaces both, and `null` turns them off.
