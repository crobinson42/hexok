---
"@hexok/queue-redis": patch
---

A `{ retryInMs }` result leaves the original entry pending when Redis cannot store its replacement. The retry script used to acknowledge the entry before the write, so a failed write lost the retry.
