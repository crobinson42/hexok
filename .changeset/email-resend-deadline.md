---
"@hexok/email-resend": minor
---

A request that Resend does not answer within 60 seconds is cancelled and retried. One attempt could hang for 5 minutes, and four attempts for 20.

A message without an `idempotencyKey` gets a random one per `send`, so a retry after a lost answer does not send the email twice. Two `send` calls are still two emails.

Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.
