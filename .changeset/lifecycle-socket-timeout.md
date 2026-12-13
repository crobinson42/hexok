---
"@hexok/ioredis-lifecycle": minor
---

`openRedis` sets `socketTimeout` to 30 seconds. When Redis sends nothing for that long while a command waits, ioredis reconnects and sends the unanswered commands again. A connection that went silent without closing could hang for about 15 minutes on Linux. An idle connection is not affected. A `socketTimeout` you pass wins, and `undefined` turns it off.

If your own adapter opens a client with `openRedis` for a command that blocks 30 seconds or longer, or forever, pass a `socketTimeout` above the block, or `undefined`. The README shows the timeouts a blocking connection needs.
