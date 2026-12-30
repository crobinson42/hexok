# @hexok/maintenance

Maintenance mode. Install with `npm i @hexok/maintenance`. A Redis adapter with an on and off command is `@hexok/maintenance-redis`.

While the switch is on, every process answers `503` in place of the application, and background work pauses. No deploy or restart is needed.

```ts
import { Maintenance } from '@hexok/maintenance';
import { RedisMaintenanceSwitch } from '@hexok/maintenance-redis';

const maintenanceSwitch = new RedisMaintenanceSwitch({
  redis: config.redisUrl,
  key: 'blog:maintenance',
});
await maintenanceSwitch.start();

const maintenance = new Maintenance({
  switch: maintenanceSwitch,
  allow: ['/healthz'],
});
await maintenance.start();

http.createServer(maintenance.node(app)).listen(port);
```

## Servers

`node()` wraps a Node request handler, and `fetch()` wraps a fetch handler. Between them they fit most servers. Wrap the outermost handler, so nothing of the application runs.

| Server | Wrap |
| --- | --- |
| Node | `http.createServer(maintenance.node(handler))` |
| Express | `http.createServer(maintenance.node(app))` |
| Koa | `http.createServer(maintenance.node(app.callback()))` |
| Fastify | `Fastify({ serverFactory: (handler) => http.createServer(maintenance.node(handler)) })` |
| Nest on Express | `http.createServer(maintenance.node(app.getHttpAdapter().getInstance()))` after `await app.init()` |
| Hono, srvx | `serve({ fetch: maintenance.fetch(app.fetch) })` |

A WebSocket upgrade does not reach a Node request handler. Wrap that listener too: `server.on('upgrade', maintenance.upgrade(listener))`. Connections that are already open stay open.

## The response

The status is `503`, with `Cache-Control: no-store` and `Retry-After`. A client that accepts `text/html` gets a small page. Any other client gets problem JSON (RFC 9457) with the message in `detail`. `Retry-After` is 60 seconds unless the notice sets it.

The application's middleware does not run for this response, CORS included. A browser on another origin cannot read the `503` unless `headers` adds `access-control-allow-origin`. CORS preflights always pass to the application.

| Option | Default | Does |
| --- | --- | --- |
| `switch` | required | The `MaintenanceSwitch` to read. |
| `allow` | none | Paths the application still answers. Exact match, without the query. |
| `refreshMs` | `1000` | Time between reads of the switch. |
| `headers` | none | `(request) => headers` to add to the `503`. |
| `render` | page or problem JSON | `(notice, request) => ({ contentType, body })`. |
| `logger` | `console` | Receives each change, and a switch that cannot be reached. |

Put the health check in `allow`, and keep it passing. A replica that looks unhealthy is restarted or taken out of service, and then nothing is left to answer.

## Background work

A `503` does not stop a worker. `pausable` runs work only while maintenance is off.

```ts
await maintenance.pausable({
  resume: () => queue.subscribe('jobs', options),
  pause: () => queue.unsubscribe('jobs', options),
});
```

A process that starts during maintenance does not call `resume` until it ends. The first `resume` rejects `pausable` when it fails. A later failure is logged, and tried again at the next read, with a `pause` before the `resume`. Both must be safe to call again.

## The switch

| Method | Does |
| --- | --- |
| `read()` | Resolves `{ active: false }` or `{ active: true, notice }`. |
| `turnOn(notice?)` | Turns it on. `notice` is `{ message?, retryAfterSeconds? }`. |
| `turnOff()` | Turns it off. |

Requests use the last state read, and never wait for the store. When the store cannot be reached, a running process keeps that state. `start()` rejects when the first read fails, because the process cannot know whether it may serve. An adapter rejects with `MaintenanceError.Unavailable`.

`MemoryMaintenanceSwitch` holds the state in one process. Use it in tests, and to hold a process in maintenance whatever the shared switch says:

```ts
new MemoryMaintenanceSwitch({ active: true, notice: {} });
```

A process built this way needs no store. It can run while Redis itself is being changed, or stand in for an application that is stopped.

## What it does not do

- It is not a lock. A process follows the switch within `refreshMs` plus the time of one read. Requests that are already running continue, and a process that cannot reach the store does not follow at all. Before a migration, wait for that time plus your longest request. When one late write would do harm, stop the processes instead.
- It cannot answer for a process that is not running. The host, the load balancer, or a stand-in process does.
- It does not know who the caller is, so it lets nobody past the switch.
