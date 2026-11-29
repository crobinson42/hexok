---
"@hexok/queue-redis": patch
---

A failed publish no longer exposes the payload in its error. A message that is not `sensitive` had it in `command.args`. When Redis does not know `XADD`, such as after `rename-command`, the error message also quoted it, even for a `sensitive` message. The error keeps `command.name` when the message is not `sensitive`, and each argument is `[REDACTED]`. A failed publish still parks the payload of a message that is not `sensitive`, but the parked error no longer quotes it.

Connection errors, such as a rejected login, are logged without the Redis password. This needs `@hexok/ioredis-lifecycle` 1.1.0, and the range is raised to `^1.1.0`.
