---
"@hexok/email-resend": major
---

A 409 `invalid_idempotent_request` now throws `EmailError.KeyConflict`, not `EmailError.Rejected`. Resend stores only requests that succeeded, so this 409 means an earlier request with that key was accepted and an email went out. `Rejected` says the email was refused, which invites a second send. The error is not retried or parked. Its message is fixed, holds no recipient and no key, and does not change with `exposeProviderErrors`. Code that matched `Rejected` for this case must match `KeyConflict`.

The `@hexok/email` range is now `^0.4.0`. Upgrade `@hexok/email-resend` together with `@hexok/email` 0.4.0.
