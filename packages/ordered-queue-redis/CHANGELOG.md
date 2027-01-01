# @hexok/ordered-queue-redis

## 0.1.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.1.0

### Minor Changes

- [#88](https://github.com/crobinson42/hexok/pull/88) [`e568d54`](https://github.com/crobinson42/hexok/commit/e568d54f0b4281bac1ffa16c026d6fa1007e23ba) Thanks [@crobinson42](https://github.com/crobinson42)! - Add the ordered queue port and its Redis adapter to the catalog. Install `@hexok/ordered-queue` and `@hexok/ordered-queue-redis` together. A retry holds its place for that key and consumer group until the message succeeds or an operator resolves the block.

### Patch Changes

- Updated dependencies [[`e568d54`](https://github.com/crobinson42/hexok/commit/e568d54f0b4281bac1ffa16c026d6fa1007e23ba)]:
  - @hexok/ordered-queue@0.1.0
