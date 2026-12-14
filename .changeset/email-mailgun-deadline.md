---
"@hexok/email-mailgun": minor
---

A request that Mailgun does not answer within 60 seconds throws `Unavailable`. It could hang without an end. Mailgun may still have accepted the message.

Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

The README names the supported `mailgun.js` range, `^14`.
