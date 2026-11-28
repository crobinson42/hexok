---
"@hexok/queue-redis": patch
---

`maintain({ dryRun: false, retentionMs })` lists a topic in `trimmed` only when the trim removed entries. It used to list any topic whose first entry was old enough, even when the approximate trim removed nothing. The README says that age trims are approximate, how long a `sensitive` payload stays in Redis, and how to encrypt it with `encode` and `decode`.
