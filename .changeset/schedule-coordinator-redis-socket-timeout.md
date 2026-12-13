---
"@hexok/schedule-coordinator-redis": patch
---

A connection that stops answering without closing is replaced after 30 seconds without an answer. It could hang for about 15 minutes on Linux. The default comes from `@hexok/ioredis-lifecycle`, and a `socketTimeout` in the `redis` options wins.
