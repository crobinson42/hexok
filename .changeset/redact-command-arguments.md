---
"@hexok/ioredis-lifecycle": minor
---

Errors no longer hold Redis command arguments, which can be a payload or the Redis password. This covers the errors `run()` and `context.run` reject with and the errors the lifecycle logs. With ioredis 6.0.0, a rejected login logged the password. ioredis 6.1.0 redacts it in `command.args`, but not where Redis quotes it in the message, which happens when `AUTH` is disabled.

`run()` used to pass a command's error through unchanged. It still rejects with the same error object, with its class, `code`, and `command.name`. Each item of `command.args` is now `[REDACTED]`. Arguments that Redis quotes in an unknown-command error are cut from `message` and `stack`. If the error has `previousErrors`, those errors are redacted too.

`run()` does not look inside a resolved value, such as the pairs from a pipeline's `exec()`. Check the pairs inside the `run()` callback and throw the error there, so it is redacted.

If an earlier version may have logged a rejected login, check those logs and change the password if it is there.
