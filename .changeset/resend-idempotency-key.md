---
"@hexok/email-resend": patch
---

An `idempotencyKey` that cannot be sent as an HTTP header throws `Rejected` before any call to Resend. These are keys with an ASCII control character other than tab, such as a line break, or a character above U+00FF. Most of them failed as `Unavailable`, which was parked and looked temporary. A line break at the start or end was trimmed, so two keys could become the same key.
