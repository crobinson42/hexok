---
"@hexok/ioredis-lifecycle": minor
"@hexok/queue-redis": minor
"@hexok/broadcast-redis": minor
"@hexok/schedule-coordinator-redis": minor
"@hexok/auth-redis": minor
---

`redis` takes a URL, ioredis options, or `{ url, options }`. With `{ url, options }`, what the URL states wins, such as host, port, credentials, database, and TLS, and the options set the rest, such as `commandTimeout`. `@hexok/ioredis-lifecycle` exports the `RedisConnection` type, and `openRedis(redis, overrides?)` applies `overrides` over every form.
