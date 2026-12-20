---
"@hexok/logger": minor
---

Add `RedactingLogger({ sink, redact })`, `Redact`, `redactError(error, redact)`, `redactFields(fields, redact)`, and `normalizeFields`. hexok walks the logged `Error`, its `cause` and `AggregateError` members, every `Error` in the fields of every level at any depth in plain objects and arrays, and child bindings once. The application's `redact.error(error)` decides, once for each original `Error` in a call, outermost first, with the `Error` as it was thrown. It returns `undefined` or the same `Error` to keep it, a string for the same error with that message, or an `Error` to replace it. A copy is a plain `Error` or `AggregateError` with the original name, the redacted `cause` or `errors`, and a safe `code`. Errors stay `Error`s. An error is returned as the same object when nothing changed, and the input is never changed. Class instances, `Map`s, and `Date`s are not walked, and there is no `text` callback.

This replaces the `RedactingLogger` that two applications carry as copies. The README has a Redaction section in place of "Redaction is the application's job".

`@hexok/logger` is 0.x, so this minor is outside the `^0.2` range of `@hexok/logger-sentry` and `@hexok/logger-newrelic`. Upgrade them together with it.
