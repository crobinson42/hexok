---
"@hexok/auth": minor
---

`MemorySessionStore` now refuses what `RedisSessionStore` refuses. It takes an optional `identity` schema, with the same name and meaning as `RedisSessionStoreConfig.identity`, and `I` is inferred from it. `open` checks the identity you pass against the schema, as `RedisSessionStore` does at `open`, and then its JSON form, as Redis does at read, and throws the same `VALIDATION` error with its issues. `resolve` returns a new object parsed from the stored JSON, and with a schema it is the schema's output. If the stored identity fails the schema on read, the record is deleted and `resolve` returns `ended`, as in Redis. Before, a schema that accepted a `Date` passed in memory, and every Redis read failed its check, so logins ended.

Behavior change, with or without a schema: an identity now makes a JSON round trip. A `Date` comes back as a string, a `Map` as `{}`, and a `bigint` throws at `open`. `resolve` no longer returns the object you passed to `open`, so a test that relies on instance identity, or that keeps a value that is not JSON in the memory store, must change.

`@hexok/auth` is 0.x, so this minor is outside the `^0.1` range of `@hexok/auth-redis` and `@hexok/auth-jose`. Upgrade them together with it.
