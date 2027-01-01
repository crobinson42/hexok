# @hexok/logger-sentry

## 2.0.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 2.0.0

### Major Changes

- [#94](https://github.com/crobinson42/hexok/pull/94) [`f03a29b`](https://github.com/crobinson42/hexok/commit/f03a29bf33599ac2251f09c2b104d303d90230bb) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `SentryLogsLogger`, which sends `info`, `warn`, and `error` lines to Sentry Logs through the structural `SentryLogsLike` client, with `minLevel` (`'info'` by default), bindings, and attributes built from the fields. Add `minLevel` (`'warn'` by default, as today) to `SentryLogger`. With `'error'`, `warn` sends nothing.
  
  The `@hexok/logger` range is now `^0.3.0`. Upgrade `@hexok/logger-sentry` together with `@hexok/logger` 0.3.0.

### Patch Changes

- Updated dependencies [[`7418184`](https://github.com/crobinson42/hexok/commit/741818474951de5184027605a198e1c36a271b54)]:
  - @hexok/logger@0.3.0

## 1.0.1

### Patch Changes

- [#79](https://github.com/crobinson42/hexok/pull/79) [`7720757`](https://github.com/crobinson42/hexok/commit/7720757b3b24ef95d5894c10779361bc903cd1bf) Thanks [@crobinson42](https://github.com/crobinson42)! - Docs: the `@sentry/node` peer range is `>=11`.

## 1.0.0

### Major Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.1.1

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c), [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e), [`269f90b`](https://github.com/crobinson42/hexok/commit/269f90bc6cbcec83d681d1151d96882bd3dbcb3e)]:
  - hexok@2.2.3
  - @hexok/logger@0.2.0

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/logger-sentry.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6), [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8)]:
  - hexok@2.2.0
  - @hexok/logger@0.1.0
