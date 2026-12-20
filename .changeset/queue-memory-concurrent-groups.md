---
"@hexok/queue": patch
---

The `MemoryQueue` README and TSDoc say that a drain round runs each group's ready entries at the same time, up to `concurrency` per subscription, as Redis does, and that a test which expects a retried entry to settle calls `advance(ms)` past the retry delay, not `drain()`.
