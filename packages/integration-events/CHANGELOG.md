# @hexok/integration-events

## 0.3.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.3.0

### Minor Changes

- [#88](https://github.com/crobinson42/hexok/pull/88) [`e568d54`](https://github.com/crobinson42/hexok/commit/e568d54f0b4281bac1ffa16c026d6fa1007e23ba) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `prepareIntegrationEvent` and `createIntegrationDispatcher` for ordered delivery. Publish all versions in one entry and route each event type to one handler or an explicit ignore. Document the helpers in the agent reference.

## 0.2.6

### Patch Changes

- [#83](https://github.com/crobinson42/hexok/pull/83) [`fbbba58`](https://github.com/crobinson42/hexok/commit/fbbba582e5c55e8ba10d4c287976034dbdee3d12) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says how `@hexok/queue-redis` 4.0 decides how long entries stay.

## 0.2.5

### Patch Changes

- [#82](https://github.com/crobinson42/hexok/pull/82) [`d15a24a`](https://github.com/crobinson42/hexok/commit/d15a24ad6469891176c013f954285fee9efd5267) Thanks [@crobinson42](https://github.com/crobinson42)! - Without a `logger`, errors go to the console. They used to be dropped. Pass a logger to send them elsewhere.

## 0.2.4

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.2.3

### Patch Changes

- [#52](https://github.com/crobinson42/hexok/pull/52) [`dfccf36`](https://github.com/crobinson42/hexok/commit/dfccf36de76a705f1868723819eedf894777d2c6) Thanks [@crobinson42](https://github.com/crobinson42)! - `IntegrationSubscriber` parks and drops data the message schema rejects when the contract package has its own copy of `hexok`. Before, the error went back to the queue as a failed delivery, and nothing was logged or parked by the subscriber. It now also matches an `Error` named `CodedError` with code `VALIDATION`. Other errors still follow the queue's retry rules.

## 0.2.2

### Patch Changes

- [#33](https://github.com/crobinson42/hexok/pull/33) [`ec51bd1`](https://github.com/crobinson42/hexok/commit/ec51bd188f5db76147d69b24e7e37ebe7100c87f) Thanks [@crobinson42](https://github.com/crobinson42)! - Export `MessageClass`, the type `Message` returns. An app that emits declarations can now export a `Message` or `Contract` class.

## 0.2.1

### Patch Changes

- Updated dependencies [[`8f45f44`](https://github.com/crobinson42/hexok/commit/8f45f4450ae01cc9ac376d5ddf026cfa458be2bf)]:
  - @hexok/queue@2.0.0

## 0.2.0

### Minor Changes

- [#21](https://github.com/crobinson42/hexok/pull/21) [`65f4594`](https://github.com/crobinson42/hexok/commit/65f45942bef5c4e9353ec8075a6878eeed658808) Thanks [@crobinson42](https://github.com/crobinson42)! - `publish` validates each payload in the JSON form the queue carries and sends that form, so a `Date`, `bigint`, or other value that does not survive JSON fails at `publish` instead of at every consumer. `downgrade.map` receives the schema's output. A failed park makes the delivery throw, so the queue retries it instead of dropping it. A failed or concurrent `subscribe` leaves nothing half subscribed. Parked records carry `attempts`.

### Patch Changes

- Updated dependencies [[`b671d05`](https://github.com/crobinson42/hexok/commit/b671d05d2da64ef685a7aaf91b8a579dcda60073)]:
  - hexok@2.2.5

## 0.1.0

### Minor Changes

- [#19](https://github.com/crobinson42/hexok/pull/19) [`df8d786`](https://github.com/crobinson42/hexok/commit/df8d786f69ebb91253c5c8071d2bdb921e29199a) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `@hexok/integration-events`. A `Contract` names a product's topics and versioned `Message` classes. `IntegrationPublisher` publishes them as CloudEvents envelopes through a `Queue`, with a downgraded copy for each earlier version. `IntegrationSubscriber` subscribes `EventHandler`s with one consumer group per service and handler.

### Patch Changes

- Updated dependencies [[`c456d74`](https://github.com/crobinson42/hexok/commit/c456d741b5fde1d356646c4eb043d766cee6b03e)]:
  - hexok@2.2.4
