---
"@hexok/email-mailgun": major
---

The `@hexok/email` range is now `^0.4.0`, because `@hexok/email` 0.4.0 adds `EmailError.KeyConflict` and a 0.x minor is outside the old `^0.3` range. The adapter does not change. Mailgun does not dedupe on an idempotency key, so it never throws `KeyConflict`. Upgrade `@hexok/email-mailgun` together with `@hexok/email` 0.4.0.
