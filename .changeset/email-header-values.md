---
"@hexok/email": patch
"@hexok/email-resend": patch
"@hexok/email-mailgun": patch
---

`assertEmailMessage` throws `InvalidHeader` for a line break or NUL in `subject`, `from.email`, `replyTo`, `to`, `cc`, `bcc`, or an attachment's `filename` or `contentType`. Before, it checked only `from.name` and `headers`. The Resend and Mailgun adapters refuse such a message before they call the provider. An app that takes one of these values from user input or inbound mail should replace line breaks before it sends.
