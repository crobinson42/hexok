---
"@hexok/email-resend": patch
---

A 409 `concurrent_idempotent_requests` is retried and becomes `Unavailable`, not `Rejected`, because the first request may still send the email. A 409 `invalid_idempotent_request` stays `Rejected` and now says the key was used with a different payload.
