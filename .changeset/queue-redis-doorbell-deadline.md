---
"@hexok/queue-redis": patch
---

The queue recovers on its own from a connection that stops answering without closing. It used to wait for the operating system, up to about 15 minutes on Linux. The commands connection is replaced after 30 seconds without an answer, and the doorbell after `blockMs` plus 10 seconds.

The doorbell now also ignores `blockingTimeout` and `socketTimeout` from the `redis` options, as it already did `commandTimeout`. A `socketTimeout` at or below `blockMs` used to make it reconnect on every idle read. No timeout you set needs to allow for `blockMs`.
