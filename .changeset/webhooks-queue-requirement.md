---
"@hexok/webhooks": patch
---

The README says webhooks needs an adapter of `@hexok/queue` 2, such as `@hexok/queue-redis` 2. With `@hexok/queue-redis` 1, a failed delivery is lost without a retry, an error log, or a parked record.
