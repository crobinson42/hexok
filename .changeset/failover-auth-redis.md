---
"@hexok/auth-redis": patch
---

Recovers after a Redis failover that leaves the connection to the old primary open. Opening a session no longer fails until the connection closes, and a lookup reaches the new primary within 30 seconds. It needs `@hexok/ioredis-lifecycle` 1.5.0, so this release raises that range.
