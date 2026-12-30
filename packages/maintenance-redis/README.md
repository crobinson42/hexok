# @hexok/maintenance-redis

Redis switch for `@hexok/maintenance`, and a command to turn it on and off. Install with `npm i @hexok/maintenance @hexok/maintenance-redis`. Depends on `ioredis` 6. The adapter name in errors and logs is `maintenance`.

```ts
import { RedisMaintenanceSwitch } from '@hexok/maintenance-redis';

const maintenanceSwitch = new RedisMaintenanceSwitch({
  redis: 'redis://127.0.0.1:6379',
  key: 'blog:maintenance',
});
await maintenanceSwitch.start();
await maintenanceSwitch.turnOn({ message: 'Back at 10:00' });
await maintenanceSwitch.stop();
```

The port and the server wrappers are in the [`@hexok/maintenance` README](https://crobinson42.github.io/hexok/packages/maintenance/).

## Command

Add a script to `package.json`, with the key the application uses:

```json
{ "scripts": { "maintenance": "hexok-maintenance --key blog:maintenance" } }
```

```bash
npm run maintenance -- on --message "Back at 10:00" --retry-after 600
npm run maintenance -- status
npm run maintenance -- off
```

It reads `REDIS_URL`, which is required. The exit code is 0 when it worked, 1 when Redis could not be reached, and 2 for bad usage. It returns once Redis holds the state. Each process follows within its `refreshMs`.

## Options

| Option | Default | Does |
| --- | --- | --- |
| `redis` | required | A URL, or `{ url, options }`, or an ioredis options object. |
| `key` | `hexok:maintenance` | The one key that holds the state. |
| `commandTimeoutMs` | `1000` | How long a call may wait for Redis before it rejects with `Unavailable`. |
| `startTimeoutMs` | `10000` | Rejects `start()` when Redis is not ready in time. |
| `stopTimeoutMs` | `1000` | The total time `stop()` may take. |
| `logger` | the console, `warn` and `error` only | A `LogSink`, such as `@hexok/logger` or `console`. |

Applications that share a Redis need a `key` each. With the same key, one command puts them all in maintenance.

## How it stores the state

The key holds the notice as JSON, with no expiry. It is absent while maintenance is off. Any other value reads as on with no notice, so `SET blog:maintenance 1` works in an emergency.

Redis must keep the key. A Redis that restarts without its data, or that evicts keys without an expiry, turns maintenance off. Before you work on that Redis, start the processes with a `MemoryMaintenanceSwitch` that is on.

## Errors

A call that Redis does not answer rejects with `MaintenanceError.Unavailable`, and the original error is its `cause`. A `LifecycleError` such as `NotStarted` is wrapped the same way. After `Unavailable`, a `turnOn` or `turnOff` may still have reached Redis. Both are safe to send again.

## ACL

This is the least-privilege user for this adapter. Replace `CHANGE_ME`.

```text
ACL SETUSER hexok-maintenance on >CHANGE_ME resetchannels ~hexok:maintenance -@all +get +set +del +info +client|setinfo
```

The key pattern follows `key`. An application only needs `+get`. The command needs `+set` and `+del` too. Redis 7.0 rejects `+client|setinfo` in `ACL SETUSER`. Remove that rule there.
