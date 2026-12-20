---
"@hexok/email": minor
---

Add `EmailError.KeyConflict`, with the message `Email idempotency key was already used with different content`. An adapter for a provider that dedupes on `idempotencyKey` throws it when an email with that key was accepted earlier with different content. This email was not sent, and retrying with the same key gets the same answer. It completes the contract of the existing `idempotencyKey` field. It is not `Rejected`, which says the email was refused.

`@hexok/email` is 0.x, so this minor is outside the `^0.3` range of `@hexok/email-resend` and `@hexok/email-mailgun`. Upgrade them together with it.
