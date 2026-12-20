---
"@hexok/logger-sentry": major
---

Add `SentryLogsLogger`, which sends `info`, `warn`, and `error` lines to Sentry Logs through the structural `SentryLogsLike` client, with `minLevel` (`'info'` by default), bindings, and attributes built from the fields. Add `minLevel` (`'warn'` by default, as today) to `SentryLogger`. With `'error'`, `warn` sends nothing.

The `@hexok/logger` range is now `^0.3.0`. Upgrade `@hexok/logger-sentry` together with `@hexok/logger` 0.3.0.
