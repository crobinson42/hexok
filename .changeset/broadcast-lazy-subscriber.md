---
"@hexok/broadcast-redis": minor
---

The first `subscribe()` after `start()` opens the subscriber connection, so a process that only publishes holds one connection. `start()` opens and waits for the publisher alone, and `startTimeoutMs` covers only the publisher. `SUBSCRIBE` and `UNSUBSCRIBE` wait for the subscriber to be ready and keep call order, so `enableOfflineQueue: false` still works. A subscriber that ends before it is ready rejects `subscribe()` with `EndedBeforeReady`.
