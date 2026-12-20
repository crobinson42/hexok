---
"@hexok/logger-newrelic": major
---

Add `minLevel` (`'error'` by default, as today). With `'warn'`, `warn` calls `noticeError(message, attributes)`. The README now gives the `newrelic` peer range as `>=14`, which is what `package.json` says.

The `@hexok/logger` range is now `^0.3.0`. Upgrade `@hexok/logger-newrelic` together with `@hexok/logger` 0.3.0.
