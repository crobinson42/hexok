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

The walk goes through plain objects and arrays only. A class instance, a `Date`, and a `Map` pass through, so their own `toJSON` or serialization still applies. An `Error` inside a class instance is written as that instance serializes it, which for an `Error` property is `{}` or its own properties. A plain object or array that holds an `Error` is copied, and the copy has string keys only. One that holds no `Error` is passed on as it is. A plain object or array that contains itself is written as `'[Circular]'` at the repeat. One nested 64 levels below the fields is written as `'[Truncated]'`, so a deep value cannot throw out of a log call or grow its output. The copy of its ancestors is made for that too.

Normalization does not redact. An error `message` can still quote data, and so can a `cause` message and a field value. See [Redaction](#redaction).

`@hexok/logger-sentry` and `@hexok/logger-newrelic` pass the `Error` object itself to the vendor SDK. The SDK decides what to send, and the rules above do not apply to it.

## Redaction

`RedactingLogger` applies the application's policy to a log call before its sink sees it. hexok walks. The application decides.

```ts
import { JsonLineLogger, RedactingLogger, type Redact } from '@hexok/logger';

const redact: Redact = {
  error: (error) => (error.name.startsWith('Mongo') ? 'message withheld' : undefined),
};
const logger = new RedactingLogger({ sink: new JsonLineLogger(), redact });
```

`redact.error(error)` is called once for each original `Error` in a log call, outermost first, with the `Error` as it was thrown. Its own properties are there to read, such as a driver's `keyValue`. It returns:

- `undefined`, `null`, or the same `Error`, to keep it. Any other value that is not a string or an `Error` throws a `TypeError`.
- A string, for the same error with that message. hexok builds the copy.
- An `Error`, which replaces the original outright. hexok does not call the callback for it, and still walks its `cause` and `errors`. When the replacement is another original of the same call, the original takes that error's own result. This is the case for a policy that unwraps an error to its `cause`, so the cause has one result wherever it appears. A link that would point back at the original is left out. A replacement that is an ancestor still being built is left out the same way. When two errors replace each other, the result is a copy with the name and safe `code` of the replacement and the message `'[Circular]'`.

A copy is a plain `Error`, or an `AggregateError` when the original is one. It has the original `name`, the new message, a stack whose header holds the new message above the original call sites, the redacted `cause` or `errors`, and the safe `code` of `normalizeError`. It has no other own property, and it is not an instance of a subclass. A replacement is returned as it is, with its own properties, unless its `cause` or `errors` needed redaction. hexok then copies it, and the copy keeps the safe `code` only. A cause or member that is not an `Error` is left out of a copy. An error returns as the same object when nothing reachable from it changed, through a cycle too. When any error in a cycle needs a copy, every error in the cycle is copied, and a copy never points at an original that a copy replaces. A link that would close a cycle of copies is left out, so a copy can have no `cause` where the original had one. The input is never changed. A throw from the callback reaches the caller of the log method.

hexok walks:

- the `Error` passed to `error()`, and its `cause`, and the members of an `AggregateError`, at any depth. The callback runs once for each original in the whole call, the logged error and the fields together, and its decisions are shared;
- every `Error` in the fields of every level, at any depth in plain objects and arrays, copying only what changed, with `'[Circular]'` where a container repeats, and `'[Truncated]'` for a plain object or array nested 64 levels below the fields;
- child bindings, once, when `child()` makes the logger.

An `Error` stays an `Error` after redaction, because the sinks normalize it and `SentryLogger` sends the object itself.

hexok does not walk a class instance, a `Map`, or a `Date`. An `Error` inside one passes through as that value serializes it. It does not redact a string. A message logged as text, and a field that holds text, are the application's to keep clean. Log the error itself, so the policy can see it. There is no `text` callback.

The cost grows with the number of errors in a call and the length of their `cause` chains, because the callback runs for each one, and a chain has no depth limit. hexok builds the copies without recursion, so a chain of any length is safe. `redactError(error, redact)` and `redactFields(fields, redact)` apply the same policy outside a logger, such as in a Sentry `beforeSend` hook.
