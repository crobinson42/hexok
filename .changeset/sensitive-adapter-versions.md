---
"@hexok/email": patch
"@hexok/queue": patch
"@hexok/sms": patch
---

The README says which adapter versions support `sensitive`. The 0.1 adapters ignore it. `@hexok/sms-twilio` 0.1 parks the body of a sensitive message.
