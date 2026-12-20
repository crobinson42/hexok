# @hexok/logger

## 0.2.1

### Patch Changes

- [#90](https://github.com/crobinson42/hexok/pull/90) [`d9cbd3d`](https://github.com/crobinson42/hexok/commit/d9cbd3dfee526b684a96b96cecfea7f9cc287cf3) Thanks [@crobinson42](https://github.com/crobinson42)! - Normalize every `Error` in `ConsoleLogger`, `JsonLineLogger`, and `MemoryLogger`, not only the argument of `error()`. An `Error` in call fields or child bindings, at any depth in plain objects and arrays, now logs `name`, `message`, `stack`, and a safe `code`. An `Error` from another realm counts. Before, `JsonLineLogger` wrote an error in fields as its own properties only. It dropped `message` and `stack` and could write data such as a Mongo `keyValue`. `ConsoleLogger` had the same leak, through `JSON.stringify` of the fields.
  
  `normalizeError` also keeps an `Error` `cause` and up to 10 members of an `AggregateError` as `errors`, to four levels with a cycle guard. It keeps `code` only when it is a number or a short constant-like string, writes `name` and `message` as strings, and never copies other own properties. `NormalizedError` gains the optional `code`, `cause`, and `errors`. A hexok catalog error in fields keeps `name`, `message`, and a safe `code`, and loses `catalog` and `data`. A plain object or array that contains itself logs as `'[Circular]'` instead of throwing. A class instance in fields is not walked, so its own serialization still applies.
  
  `MemoryLogger` records the normalized object instead of the `Error` it was given. A test that asserts `fields.err instanceof Error` must read `fields.err.message` instead. A plain object or array that holds an `Error` is recorded as a copy, so `toBe(sameObject)` on that field fails. The copy has string keys only, so symbol keys are dropped. A container with no `Error` is recorded as it is.

## 0.2.0

### Minor Changes

- [`269f90b`](https://github.com/crobinson42/hexok/commit/269f90bc6cbcec83d681d1151d96882bd3dbcb3e) Thanks [@crobinson42](https://github.com/crobinson42)! - `TeeLogger` forwards each call to every sink, in order. A throw stops later sinks.

### Patch Changes

- [`98ddb05`](https://github.com/crobinson42/hexok/commit/98ddb05bd487c3118f8d16797a17a134274ad05e) Thanks [@crobinson42](https://github.com/crobinson42)! - Adapter classes are closed. Wrap one in your own adapter of the port when you need extra logic.
- Updated dependencies [[`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c)]:
  - hexok@2.2.3

## 0.1.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`804ad44`](https://github.com/crobinson42/hexok/commit/804ad44d647cccc69537d5a09abd84ff210f4bf8) Thanks [@crobinson42](https://github.com/crobinson42)! - Initial 0.1.0 release of @hexok/logger.

### Patch Changes

- Updated dependencies [[`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159), [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6)]:
  - hexok@2.2.0
