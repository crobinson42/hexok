---
"@hexok/rate-limit-redis": minor
---

Add `@hexok/rate-limit-redis`: `RedisRateLimiter`, a token bucket on one Redis string per key and one Lua script. Each call has a `commandTimeoutMs` and rejects with `RateLimitError.Unavailable` when Redis does not answer in time. A take refused with `READONLY` after a failover is sent again to the new primary.
