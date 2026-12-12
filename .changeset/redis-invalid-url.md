---
"@hexok/ioredis-lifecycle": minor
---

`openRedis` no longer throws an error that holds the Redis URL and its password. A URL that does not parse throws a `TypeError` with the same `ERR_INVALID_URL` code and no `input`.
