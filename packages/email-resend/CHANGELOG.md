# @hexok/email-resend

## 2.0.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 2.0.0

### Major Changes

- [#91](https://github.com/crobinson42/hexok/pull/91) [`d5bdab2`](https://github.com/crobinson42/hexok/commit/d5bdab2fdae18e535353f35c0ce31b3e251943b4) Thanks [@crobinson42](https://github.com/crobinson42)! - A 409 `invalid_idempotent_request` now throws `EmailError.KeyConflict`, not `EmailError.Rejected`. Resend stores only requests that succeeded, so this 409 means an earlier request with that key was accepted and an email went out. `Rejected` says the email was refused, which invites a second send. The error is not retried or parked. Its message is fixed, holds no recipient and no key, and does not change with `exposeProviderErrors`. Code that matched `Rejected` for this case must match `KeyConflict`.
  
  The `@hexok/email` range is now `^0.4.0`. Upgrade `@hexok/email-resend` together with `@hexok/email` 0.4.0.

### Patch Changes

- Updated dependencies [[`f4b8e09`](https://github.com/crobinson42/hexok/commit/f4b8e092268bc443a7548c4046b3966f104e4730)]:
  - @hexok/email@0.4.0

## 1.2.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`66cae0f`](https://github.com/crobinson42/hexok/commit/66cae0f1e5bd4256fadaf08fd20ce246fb9ea200) Thanks [@crobinson42](https://github.com/crobinson42)! - A request that Resend does not answer within 60 seconds is cancelled and retried. One attempt could hang for 5 minutes, and four attempts for 20.
  
  A message without an `idempotencyKey` gets a random one per `send`, so a retry after a lost answer does not send the email twice. Two `send` calls are still two emails.
  
  Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.

## 1.1.5

### Patch Changes

- [#79](https://github.com/crobinson42/hexok/pull/79) [`27a34b7`](https://github.com/crobinson42/hexok/commit/27a34b779e6a3d9267f1d203aa39319cd5484178) Thanks [@crobinson42](https://github.com/crobinson42)! - A 409 `concurrent_idempotent_requests` is retried and becomes `Unavailable`, not `Rejected`, because the first request may still send the email. A 409 `invalid_idempotent_request` stays `Rejected` and now says the key was used with a different payload.

## 1.1.4

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 1.1.3

### Patch Changes

- [#48](https://github.com/crobinson42/hexok/pull/48) [`094e6a3`](https://github.com/crobinson42/hexok/commit/094e6a399ba36d942115d8979d2ef78c4f907620) Thanks [@crobinson42](https://github.com/crobinson42)! - An `idempotencyKey` that cannot be sent as an HTTP header throws `Rejected` before any call to Resend. These are keys with an ASCII control character other than tab, such as a line break, or a character above U+00FF. Most of them failed as `Unavailable`, which was parked and looked temporary. A line break at the start or end was trimmed, so two keys could become the same key.

## 1.1.2

### Patch Changes

- [#45](https://github.com/crobinson42/hexok/pull/45) [`05cb873`](https://github.com/crobinson42/hexok/commit/05cb873aa1482b164b454c1bc0521ff30455d53d) Thanks [@crobinson42](https://github.com/crobinson42)! - `assertEmailMessage` throws `InvalidHeader` for a line break or NUL in `subject`, `from.email`, `replyTo`, `to`, `cc`, `bcc`, or an attachment's `filename` or `contentType`. Before, it checked only `from.name` and `headers`. The Resend and Mailgun adapters refuse such a message before they call the provider. An app that takes one of these values from user input or inbound mail should replace line breaks before it sends.
- Updated dependencies [[`05cb873`](https://github.com/crobinson42/hexok/commit/05cb873aa1482b164b454c1bc0521ff30455d53d)]:
  - @hexok/email@0.3.2

## 1.1.1

### Patch Changes

- [#41](https://github.com/crobinson42/hexok/pull/41) [`d9b7ca7`](https://github.com/crobinson42/hexok/commit/d9b7ca7fd1e5292eb725b59ccbb4f78f21fef40e) Thanks [@crobinson42](https://github.com/crobinson42)! - The Resend and Mailgun adapters send a `from.name` with an RFC 5322 special, such as `,`, `.`, `@`, or `<`, as a quoted-string with `"` and `\` escaped. Before, such a name broke or misparsed the From header. `assertEmailMessage` throws `InvalidHeader` for a `from.name` with a line break or NUL.
- Updated dependencies [[`d9b7ca7`](https://github.com/crobinson42/hexok/commit/d9b7ca7fd1e5292eb725b59ccbb4f78f21fef40e)]:
  - @hexok/email@0.3.1

## 1.1.0

### Minor Changes

- [#39](https://github.com/crobinson42/hexok/pull/39) [`01cf954`](https://github.com/crobinson42/hexok/commit/01cf9540c9b937398411ebf3f6793f4ef3c66448) Thanks [@crobinson42](https://github.com/crobinson42)! - `EmailMessage` takes `headers`, such as `In-Reply-To`, `References`, or `Auto-Submitted`. `assertEmailMessage` throws the new `EmailError.InvalidHeader` for a malformed name, a value with a line break or NUL, a repeated name, or a field the message already models. The Resend adapter sends `headers` as the SDK's `headers`. The Mailgun adapter sends them as `h:` fields. Quarantine parks headers except for a `sensitive` message.

### Patch Changes

- Updated dependencies [[`01cf954`](https://github.com/crobinson42/hexok/commit/01cf9540c9b937398411ebf3f6793f4ef3c66448)]:
  - @hexok/email@0.3.0

## 1.0.1

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

## 1.0.0

### Major Changes

- [`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5) Thanks [@crobinson42](https://github.com/crobinson42)! - Require Node.js 22. Retries use `p-retry` 8. A failed send still parks the attempt count.

### Patch Changes

- Updated dependencies [[`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - hexok@2.2.2

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`9df798e`](https://github.com/crobinson42/hexok/commit/9df798e9140639498f7e147cf3cad818c3bb6e9c) Thanks [@crobinson42](https://github.com/crobinson42)! - `ResendLike` accepts the `Resend` client from `resend` without a cast. `ResendEmailPayload` requires `html` or `text`, as the SDK does. `send` passes `attachments` to Resend.

  `Rejected` carries its default message instead of Resend's error text. Set `exposeProviderErrors: true` to keep the text. A `sensitive` message never exposes it and parks only counts. A failed park logs only the error name.

  `ResendEmailPayload` is now a union type that requires `html` or `text`, so an interface can no longer extend it.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`a2ef655`](https://github.com/crobinson42/hexok/commit/a2ef655e3219fc91ae783f8f662107359e1bc253), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
  - @hexok/email@0.2.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/email-resend.

- [#5](https://github.com/crobinson42/hexok/pull/5) [`dbf1516`](https://github.com/crobinson42/hexok/commit/dbf1516e1551af5d593070eb40757238b20b85d9) Thanks [@crobinson42](https://github.com/crobinson42)! - Add a quarantine port for a failed outbound attempt, and optional park hooks on the email, SMS, and Redis queue adapters.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6)]:
  - hexok@2.2.0
  - @hexok/email@0.1.0
