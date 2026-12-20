# @hexok/logger-sentry

Ships `warn` and `error` from the hexok `Logger` port to a Sentry client the app constructs. Install with `npm i @hexok/logger-sentry`. `@sentry/node` `>=11` is an optional peer and is not imported.

The adapter class is closed. Its fields and helpers are private. Wrap it in your own adapter of the port when you need extra logic.

```ts
import { SentryLogger, type SentryLike } from '@hexok/logger-sentry';

const logger = new SentryLogger({ client: Sentry as unknown as SentryLike });
logger.error(new Error('failed'), { requestId: '1' });
```

`error(Error)` calls `captureException(err, { extra })`. A string `error` and `warn` call `captureMessage(message, { level, extra })`. `debug` and `info` make no call. `child` returns a new logger over the same client. `minLevel` is `'warn'` by default. With `'error'`, `warn` makes no call, and a child keeps it.

## Sentry Logs

`SentryLogsLogger` sends `info`, `warn`, and `error` lines to Sentry Logs, and `SentryLogger` sends issues. They can sit side by side, for example in a `TeeLogger`. Its client is structural, so the package never imports the SDK, and `Sentry.logger` from `@sentry/node` 11 fits.

```ts
import * as Sentry from '@sentry/node';
import { SentryLogsLogger } from '@hexok/logger-sentry';

const logs = new SentryLogsLogger({ client: Sentry.logger, minLevel: 'info' });
```

`minLevel` is `'info'` by default, and can be `'warn'` or `'error'`. `debug` is never sent. The attributes are the bindings, then the fields, so a field wins. Each value becomes an attribute like this:

- A string, a boolean, and a finite number pass as they are.
- An array of those passes as it is.
- `undefined` and `null` are dropped.
- An `Error` is `name: message`.
- A `Date` is its ISO string, or `Invalid Date` when it is not a date.
- A `bigint` is its string, and so is a number that is not finite, such as `NaN`.
- Anything else is JSON text, because Sentry reads an object with a `value` key as a typed attribute. An `Error` inside it is normalized with `normalizeFields`, so it holds no other own property. A value that JSON throws on, such as a nested `bigint`, is the text `[unserializable]`. A function or a symbol is dropped.

`error(Error)` sends the message of the error and sets the `error.type` attribute to its name, after the fields. Wrap the logger in `RedactingLogger` from `@hexok/logger` to apply a policy before anything reaches Sentry. Sentry's own `beforeSendLog` hook can scrub text.
