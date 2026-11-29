---
"@hexok/auth-redis": patch
---

A failed `open()` no longer exposes the identity in its error. Errors from `open()`, `resolve()`, and `close()` have `[REDACTED]` for each item of `command.args`, and arguments that Redis quotes are cut from the message.

Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
