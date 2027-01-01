# @hexok/webhooks

## 0.1.6

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.1.5

### Patch Changes

- [#90](https://github.com/crobinson42/hexok/pull/90) [`a6852f2`](https://github.com/crobinson42/hexok/commit/a6852f2b03add3028550913ec7e3c8242f4c9e44) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says that the Standard Webhooks spec recommends a key length of 24 to 64 bytes, that `generateSecret` makes 32, and that the package does not check length. A mangled secret decodes to a shorter key, so an application checks the length of the secrets it accepts or stores.

## 0.1.4

### Patch Changes

- [#83](https://github.com/crobinson42/hexok/pull/83) [`fbbba58`](https://github.com/crobinson42/hexok/commit/fbbba582e5c55e8ba10d4c287976034dbdee3d12) Thanks [@crobinson42](https://github.com/crobinson42)! - The README configures the queue with `keepUnfinishedFor` from `@hexok/queue-redis` 4.0.

## 0.1.3

### Patch Changes

- [#78](https://github.com/crobinson42/hexok/pull/78) [`f8fa7ee`](https://github.com/crobinson42/hexok/commit/f8fa7ee586438fb1c8e09bd9a9ee022997bebf8e) Thanks [@crobinson42](https://github.com/crobinson42)! - `verify` no longer accepts a signature made with an empty key. A secret that decodes to no bytes, such as `''` or `whsec_`, matches nothing, and `sign` throws for it. The sender does not sign with it. An endpoint with no other secret has its delivery retried until the secret is fixed. Check receivers and endpoint stores for empty secrets.

## 0.1.2

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.1.1

### Patch Changes

- [#50](https://github.com/crobinson42/hexok/pull/50) [`9b60d6c`](https://github.com/crobinson42/hexok/commit/9b60d6c7c33210bbda0c01da7efc15efa4f60ce1) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says webhooks needs an adapter of `@hexok/queue` 2, such as `@hexok/queue-redis` 2. With `@hexok/queue-redis` 1, a failed delivery is lost without a retry, an error log, or a parked record.

## 0.1.0

### Minor Changes

- [#23](https://github.com/crobinson42/hexok/pull/23) [`db6f8f2`](https://github.com/crobinson42/hexok/commit/db6f8f2d2a4081c24bb5283923f402dea876fab9) Thanks [@crobinson42](https://github.com/crobinson42)! - New package. `Webhooks` sends a hexok `EventCatalog`'s events to endpoints a product stores behind the `WebhookEndpoints` port, over any `Queue` adapter that supports `delayMs` and retry results. It signs Standard Webhooks payloads, checks every resolved address at connect time, retries eight times over about 27.5 hours with jitter and `Retry-After` by default, with the schedule, attempts, jitter, `Retry-After` cap, retry rule, and response cap configurable and the schedule and attempts overridable per endpoint, caps sends per endpoint, and calls typed hooks for delivery logs. `checkUrl`, `generateSecret`, and `sendTest` serve a product's endpoint form. `sign` and `verify` are exported for receivers, and `verify` takes a `toleranceMs`.

### Patch Changes

- Updated dependencies [[`8f45f44`](https://github.com/crobinson42/hexok/commit/8f45f4450ae01cc9ac376d5ddf026cfa458be2bf)]:
  - @hexok/queue@2.0.0
