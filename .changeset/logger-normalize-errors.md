---
"@hexok/logger": patch
---

Normalize every `Error` in `ConsoleLogger`, `JsonLineLogger`, and `MemoryLogger`, not only the argument of `error()`. An `Error` in call fields or child bindings, at any depth in plain objects and arrays, now logs `name`, `message`, `stack`, and a safe `code`. An `Error` from another realm counts. Before, `JsonLineLogger` wrote an error in fields as its own properties only. It dropped `message` and `stack` and could write data such as a Mongo `keyValue`. `ConsoleLogger` had the same leak, through `JSON.stringify` of the fields.

`normalizeError` also keeps an `Error` `cause` and up to 10 members of an `AggregateError` as `errors`, to four levels with a cycle guard. It keeps `code` only when it is a number or a short constant-like string, writes `name` and `message` as strings, and never copies other own properties. `NormalizedError` gains the optional `code`, `cause`, and `errors`. A hexok catalog error in fields keeps `name`, `message`, and a safe `code`, and loses `catalog` and `data`. A plain object or array that contains itself logs as `'[Circular]'` instead of throwing. A class instance in fields is not walked, so its own serialization still applies.

`MemoryLogger` records the normalized object instead of the `Error` it was given. A test that asserts `fields.err instanceof Error` must read `fields.err.message` instead. A plain object or array that holds an `Error` is recorded as a copy, so `toBe(sameObject)` on that field fails. The copy has string keys only, so symbol keys are dropped. A container with no `Error` is recorded as it is.
