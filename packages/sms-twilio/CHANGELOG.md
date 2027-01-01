# @hexok/sms-twilio

## 1.1.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 1.1.0

### Minor Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, warnings and errors go to the console. They used to be dropped, so an adapter that could not reach its provider failed without a word. `debug` and `info` stay silent. Pass a `NoopLogger` from `@hexok/logger` to print nothing.
  
  The README names the supported `twilio` range, `^6`.

## 1.0.0

### Major Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.2.2

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

## 0.2.1

### Patch Changes

- [`9e42ece`](https://github.com/crobinson42/hexok/commit/9e42eced138949d2f17d3a49c0fa5cc51f2b19c5) Thanks [@crobinson42](https://github.com/crobinson42)! - `mailgun.js` `^13` and `^14` satisfy the Mailgun peer. `twilio` `^6` satisfies the Twilio peer. `^12` and `^5` still do.
- Updated dependencies [[`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985)]:
  - hexok@2.2.2

## 0.2.0

### Minor Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`970d7dd`](https://github.com/crobinson42/hexok/commit/970d7dd03e374631a7d9c7de99a1a148b068fc67) Thanks [@crobinson42](https://github.com/crobinson42)! - A failed send logs only `code`, `status`, and `attempt`, a failed park logs only the error `name`, and `Rejected` uses its catalog message. `exposeProviderErrors` restores the raw errors, except on a `sensitive` message, which parks `{ sensitive, bodyLength }` instead of `to` and `body`.

### Patch Changes

- Updated dependencies [[`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992), [`a2ef655`](https://github.com/crobinson42/hexok/commit/a2ef655e3219fc91ae783f8f662107359e1bc253), [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d)]:
  - hexok@2.2.1
  - @hexok/sms@0.2.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`dbf1516`](https://github.com/crobinson42/hexok/commit/dbf1516e1551af5d593070eb40757238b20b85d9) Thanks [@crobinson42](https://github.com/crobinson42)! - Add a quarantine port for a failed outbound attempt, and optional park hooks on the email, SMS, and Redis queue adapters.

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/sms-twilio.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6), [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8)]:
  - hexok@2.2.0
  - @hexok/sms@0.1.0
