# @hexok/email

Email port. Install with `npm i @hexok/email`. Adapters throw `EmailError`. They do not return `Result`.

```ts
import { assertEmailMessage, EmailSender, EmailError } from '@hexok/email';
```

`assertEmailMessage` throws `InvalidRecipient` when `to` is missing, empty, or only blank, `InvalidMessage` when both `text` and `html` are absent or blank, and `InvalidHeader` for a header it refuses or a line break or NUL in a value that becomes a header. Those values are `subject`, `from`, `replyTo`, `to`, `cc`, `bcc`, and an attachment's `filename` and `contentType`. The `InvalidHeader` message names the refused field, such as `subject`, `from.name`, or `attachments.filename`. For any entry in `headers` it says `headers`. It never holds a value or a custom header name. The guard checks and does not rewrite. An app that takes a subject or a name from user input or inbound mail replaces line breaks before it sends. Sandbox is an adapter constructor flag, not a field on the message.

Set `sensitive: true` on a message that holds a secret, such as a one-time code, a password reset, or a magic link. An adapter then keeps recipients, subject, and body out of quarantine and logs. `@hexok/email-resend` and `@hexok/email-mailgun` do this from 0.2.0. Their 0.1 releases ignore `sensitive`.

An adapter for a provider that dedupes on `idempotencyKey` throws `KeyConflict` when an email with that key was accepted earlier with different content. This email was not sent. Retrying with the same key gets the same answer, so a caller that gets it logs it and moves on, or sends the new content under a new key. It is not a refusal, so it is not `Rejected`, and it is not an outage, so it is not retried. `@hexok/email-resend` throws it. `@hexok/email-mailgun` does not, because Mailgun does not dedupe.

`headers` adds header fields, such as `In-Reply-To` and `References` to thread a reply, or `Auto-Submitted: auto-replied` on an automatic acknowledgement. Each adapter sends them as given. `assertEmailMessage` refuses a name that is not printable ASCII without spaces or colons, a value with a line break or NUL, the same name twice in any case, and a field the message already models: `From`, `To`, `Cc`, `Bcc`, `Reply-To`, `Subject`, `Content-Type`, `Content-Transfer-Encoding`, and `MIME-Version`. The provider may refuse others.
