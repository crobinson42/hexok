---
"@hexok/sms-twilio": minor
---

Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

The README names the supported `twilio` range, `^6`.
