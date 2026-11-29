---
"@hexok/broadcast-redis": patch
---

A failed `publish()` no longer exposes the payload in its error. Each item of `command.args` is `[REDACTED]`, and arguments that Redis quotes are cut from the message.

Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
