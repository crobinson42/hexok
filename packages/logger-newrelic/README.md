# @hexok/logger-newrelic

Forwards `error` from the hexok `Logger` port to New Relic `noticeError`. Install with `npm i @hexok/logger-newrelic`. `newrelic` `>=14` is an optional peer and is not imported.

The adapter class is closed. Its fields and helpers are private. Wrap it in your own adapter of the port when you need extra logic.

```ts
import { NewRelicLogger, type NewRelicLike } from '@hexok/logger-newrelic';

const logger = new NewRelicLogger({ client: newrelic as unknown as NewRelicLike });
logger.error(new Error('failed'), { requestId: '1' });
```

`debug` and `info` make no call. `warn` makes no call by default. `minLevel` is `'error'` by default. With `'warn'`, `warn` calls `noticeError(message, attributes)` too, and a child keeps it. A `warn` sent this way counts toward the New Relic error rate. A string is forwarded unchanged. Attribute values that are not `string`, `number`, or `boolean` become `typeof`. `child` returns a new logger over the same client.
