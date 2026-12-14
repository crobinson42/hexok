---
"@hexok/queue-redis": patch
---

Recovers after a Redis failover that leaves the connection to the old primary open. A publish that a replica refuses is sent to the new primary, and the doorbell follows it. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
