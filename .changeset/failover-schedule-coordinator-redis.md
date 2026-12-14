---
"@hexok/schedule-coordinator-redis": patch
---

Recovers after a Redis failover that leaves the connection to the old primary open. Jobs take their locks on the new primary. Before, every tick failed until the connection closed. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
