---
"@hexok/broadcast-redis": patch
---

Recovers after a Redis failover that leaves the connection to the old primary open. Within 30 seconds, the publisher and the subscriber both move to the new primary. Before, they stayed on the old one and lost messages with no error. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
