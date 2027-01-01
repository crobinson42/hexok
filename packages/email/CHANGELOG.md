# @hexok/email

## 0.4.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.4.0

### Minor Changes

- [#91](https://github.com/crobinson42/hexok/pull/91) [`f4b8e09`](https://github.com/crobinson42/hexok/commit/f4b8e092268bc443a7548c4046b3966f104e4730) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `EmailError.KeyConflict`, with the message `Email idempotency key was already used with different content`. An adapter for a provider that dedupes on `idempotencyKey` throws it when an email with that key was accepted earlier with different content. This email was not sent, and retrying with the same key gets the same answer. It completes the contract of the existing `idempotencyKey` field. It is not `Rejected`, which says the email was refused.
  
  `@hexok/email` is 0.x, so this minor is outside the `^0.3` range of `@hexok/email-resend` and `@hexok/email-mailgun`. Upgrade them together with it.

## 0.3.4

### Patch Changes

- [#54](https://github.com/crobinson42/hexok/pull/54) [`b72b769`](https://github.com/crobinson42/hexok/commit/b72b769700ad93a929dcdfd9c4e520c854326864) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says which adapter versions support `sensitive`. The 0.1 adapters ignore it. `@hexok/sms-twilio` 0.1 parks the body of a sensitive message.

## 0.3.3

### Patch Changes

- [#47](https://github.com/crobinson42/hexok/pull/47) [`47e243c`](https://github.com/crobinson42/hexok/commit/47e243ca9f21951bb6054ca95f44bc6f03506bfe) Thanks [@crobinson42](https://github.com/crobinson42)! - The `InvalidHeader` message from `assertEmailMessage` names the refused field, such as `subject`, `from.name`, or `attachments.filename`. For a custom header it says `headers`. It never holds a value or a custom header name. The code is still `InvalidHeader`.

## 0.3.2

### Patch Changes

- [#45](https://github.com/crobinson42/hexok/pull/45) [`05cb873`](https://github.com/crobinson42/hexok/commit/05cb873aa1482b164b454c1bc0521ff30455d53d) Thanks [@crobinson42](https://github.com/crobinson42)! - `assertEmailMessage` throws `InvalidHeader` for a line break or NUL in `subject`, `from.email`, `replyTo`, `to`, `cc`, `bcc`, or an attachment's `filename` or `contentType`. Before, it checked only `from.name` and `headers`. The Resend and Mailgun adapters refuse such a message before they call the provider. An app that takes one of these values from user input or inbound mail should replace line breaks before it sends.

## 0.3.1

### Patch Changes

- [#41](https://github.com/crobinson42/hexok/pull/41) [`d9b7ca7`](https://github.com/crobinson42/hexok/commit/d9b7ca7fd1e5292eb725b59ccbb4f78f21fef40e) Thanks [@crobinson42](https://github.com/crobinson42)! - The Resend and Mailgun adapters send a `from.name` with an RFC 5322 special, such as `,`, `.`, `@`, or `<`, as a quoted-string with `"` and `\` escaped. Before, such a name broke or misparsed the From header. `assertEmailMessage` throws `InvalidHeader` for a `from.name` with a line break or NUL.

## 0.3.0

### Minor Changes

- [#39](https://github.com/crobinson42/hexok/pull/39) [`01cf954`](https://github.com/crobinson42/hexok/commit/01cf9540c9b937398411ebf3f6793f4ef3c66448) Thanks [@crobinson42](https://github.com/crobinson42)! - `EmailMessage` takes `headers`, such as `In-Reply-To`, `References`, or `Auto-Submitted`. `assertEmailMessage` throws the new `EmailError.InvalidHeader` for a malformed name, a value with a line break or NUL, a repeated name, or a field the message already models. The Resend adapter sends `headers` as the SDK's `headers`. The Mailgun adapter sends them as `h:` fields. Quarantine parks headers except for a `sensitive` message.

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`a2ef655`](https://github.com/crobinson42/hexok/commit/a2ef655e3219fc91ae783f8f662107359e1bc253) Thanks [@crobinson42](https://github.com/crobinson42)! - `SmsMessage` and `EmailMessage` take `sensitive`. `Queue.publish` takes `{ sensitive }` as a third argument. An adapter keeps a sensitive message's content out of quarantine and logs.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/email.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6)]:
  - hexok@2.2.0
