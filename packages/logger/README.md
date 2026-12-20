# @hexok/logger

Logger port and in-process adapters. Install with `npm i @hexok/logger`.

The adapter classes are closed. Their fields and helpers are private. Wrap one in your own adapter of the port when you need extra logic.

```ts
import { MemoryLogger } from '@hexok/logger';

const logger = new MemoryLogger({ minLevel: 'info' });
logger.info('ready', { component: 'api' });
logger.child({ requestId: '1' }).error(new Error('failed'));
```

`debug` < `info` < `warn` < `error`. `ConsoleLogger` and `JsonLineLogger` default `minLevel` to `info`. `MemoryLogger` defaults to `debug`. `NoopLogger.child` returns itself. A memory child appends to the parent record array.

`TeeLogger` forwards each call to every sink, in constructor order. `child` returns a new tee of each sink's child. A throw from one sink stops later sinks.

The logger sets `time`, `level`, and `message` after caller fields. Neither adapter reads `process.env`.

## Errors

`ConsoleLogger`, `JsonLineLogger`, and `MemoryLogger` turn every `Error` into a plain object with `normalizeError`. That covers the argument of `error(err)`, an `Error` in call fields or child bindings, and an `Error` at any depth inside plain objects and arrays. An `Error` from another realm, such as a `vm` context, counts. `MemoryLogger` records the normalized object, not the `Error`, so a record holds what the other adapters write. A test that checks `fields.err instanceof Error` checks `fields.err.message` instead.

`normalizeError` keeps:

- `name`, `message`, and `stack`. `name` and `message` are strings. A value that is not a string is converted with `String()`.
- `code`, when it is a finite number or a string of up to 64 letters, digits, `_`, `.`, or `-`.
- `cause`, when it is an `Error`. It is normalized the same way.
- `errors`, the `Error` members of an `AggregateError`, normalized. It keeps the first 10.

It stops at four levels of errors and skips an error already on the path above it. It leaves strings and other values as they are. It returns `undefined` for a value that is not an `Error`.

It drops every other own property. Libraries put the data a request carried on their errors, such as the `keyValue` of a Mongo duplicate key error, so a copied property can write an email address or a token to your logs. A hexok catalog error keeps `name`, `message`, and a safe `code`, and loses `catalog` and `data`. Without normalization, `JSON.stringify` writes those properties and drops `message` and `stack`.

The walk goes through plain objects and arrays only. A class instance, a `Date`, and a `Map` pass through, so their own `toJSON` or serialization still applies. An `Error` inside a class instance is written as that instance serializes it, which for an `Error` property is `{}` or its own properties. A plain object or array that holds an `Error` is copied, and the copy has string keys only. One that holds no `Error` is passed on as it is. A plain object or array that contains itself is written as `'[Circular]'` at the repeat.

Normalization does not redact. An error `message` can still quote data, and so can a `cause` message and a field value. Redaction is the application's job.

`@hexok/logger-sentry` and `@hexok/logger-newrelic` pass the `Error` object itself to the vendor SDK. The SDK decides what to send, and the rules above do not apply to it.
