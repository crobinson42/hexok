---
"@hexok/logger": minor
---

Add `RedactingLogger({ sink, redact })`, `Redact`, `redactError(error, redact)`, `redactFields(fields, redact)`, and `normalizeFields`. hexok walks the logged `Error`, its `cause` and `AggregateError` members, every `Error` in the fields of every level at any depth in plain objects and arrays, and child bindings once. The application's `redact.error(error)` decides, once for each original `Error` in a call, outermost first, with the `Error` as it was thrown. It returns `undefined` or the same `Error` to keep it, a string for the same error with that message, or an `Error` to replace it. A copy is a plain `Error` or `AggregateError` with the original name, the redacted `cause` or `errors`, and a safe `code`. Errors stay `Error`s. An error is returned as the same object when nothing changed, and the input is never changed. Class instances, `Map`s, and `Date`s are not walked, and there is no `text` callback.

The README has a Redaction section in place of "Redaction is the application's job". It says what hexok walks, what the callback decides, and what passes through unwalked. A callback that returns `null` keeps the error, like `undefined`. When an error in a cycle needs a copy, every error in the cycle is copied, and a link that would close a cycle of copies is left out, so no copy points at an original. A replacement that is another original of the same call, such as an unwrapped `cause`, takes that original's own result, so one original has one result in a call. A replacement that is an ancestor being built is left out like a cycle.

`@hexok/logger` is 0.x, so this minor is outside the `^0.2` range of `@hexok/logger-sentry` and `@hexok/logger-newrelic`. Upgrade them together with it.

The field walk of every logger and of `normalizeFields` stops at 64 levels of plain objects and arrays below the fields. A container at that level is written as `'[Truncated]'`, as a repeat is written as `'[Circular]'`. A deeper value no longer throws out of a log call.
