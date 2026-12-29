# How to build a feature with hexok

Read [architecture.md](architecture.md) first. It decides where each file below goes and what it is called. Then walk the steps below three times, in this order, before you edit files.

1. **Thought.** State one user story: who acts, and what they can do. Example: as a user I can create a blog post and publish it. Name the actions a caller can invoke on their own. Creating a draft and publishing it are two use cases when both are reachable. One use case is enough when the caller can only publish.
2. **Research.** Search the codebase for that story. Note the entity, schema, error catalog, use case, ports, events, handlers, adapters, gateway route, and worker entry that already exist.
3. **Plan.** Write a short plan in the step order below. Mark each item `exists` or `add`. A step with nothing to add is `none`. Then implement in that same order.

When the task is only a plan, stop after the plan. When the task is to build the feature, implement the plan after it is written. Read the matching reference at the start of each step you implement.

## 1. User story

Write the story in one sentence. That sentence is the feature. Later files, tokens, and routes should be recognizable as parts of it.

## 2. Entities and schemas

Identify what the story persists. Define the schema, then the entity, when they are not already there.

A blog post is an id, a title, a body, and whether it is published. The schema is that shape. The entity holds the rules, such as refusing a blank title or a second publish. Read [schema.md](schema.md) and [entity.md](entity.md). Add catalog members used by those rules while you are here. Read [error.md](error.md).

## 3. Use cases and ports

Define each use case as one action, and the ports that action calls, when they are not already there.

Saving a post is a port. Publishing an event is a different port. The use case receives both on a `deps` object in its constructor and calls them from `execute` through `this.deps`. Add a second argument, `config`, only when the composition root sets flags on that long-lived instance. It does not import a driver. Read [use-case.md](use-case.md) and [port.md](port.md).

When several use cases share a load-then-rule script, such as requiring organization membership, extract an application service and put it on `deps`. Do not add a port for that script. Read [application-service.md](application-service.md). A rule across several entities that needs no port is a pure function in `policies/`.

Use `UseCase(token)` when `execute` only needs the input. Use `UseCase.context<Ctx>()` when every call in the family carries the same extra facts, such as a trace id, the actor, or the caller IP. Share one family across the gateway's use cases.

A use case that reads or changes something owned by a user or an organization checks that this caller may do it. Being signed in is not enough.

Work that runs on a schedule is a scheduled use case in `features/<feature>/scheduled/`. It does one tick. `@hexok/schedule-coordinator` calls it once across all instances.

## 3.b. Side effects

Identify work that is a consequence of the story and is outside the use case's job. Emailing subscribers after a post is published is that kind of work. Indexing and heavy computation are too.

When that work exists and the event does not, define the event and register it on a catalog. Give the use case an event-publisher port and publish the event instance at the end of `execute`, after the entity rule has run and the save has succeeded. Read [event.md](event.md) and [event-catalog.md](event-catalog.md).

When the story has no consequence beyond its own write, this step is `none`. Do not add an event so the step looks complete.

When the consequence runs in another application that deploys on its own, the event is an integration event, not a domain event. Read [integration-events.md](integration-events.md).

## 3.c. Event handlers

When step 3.b named a side effect, implement the handler if it does not exist. The handler takes its own ports on a `deps` object in the constructor. `handle` receives the event. Emailing subscribers loads addresses through a subscriber port and sends mail through a mail port. Read [event-handler.md](event-handler.md).

The same event can arrive twice. Make the second `handle` change nothing.

The handler does not subscribe itself. Subscription belongs to the adapter in step 4.

## 4. Adapters

List every port a use case or handler calls, including repositories, the event publisher, the event subscription, and outbound ports such as email. Implement each missing port as an adapter.

An adapter is the concrete port: memory while sketching, a database in the API, a fake in a test, a broker when a worker runs elsewhere. Swapping it changes the composition root. `execute` stays put. Read [adapter.md](adapter.md).

Read [mapper.md](mapper.md) when the stored document is a different shape from the domain props. Persisting `toProps()` as JSON needs no mapper.

The publisher adapter accepts `EventInstance<typeof Catalog>`. With one topic per event, it sends `event.payload` to the topic `event.token`, and the subscription adapter runs `handler.event.parse` and then `handle`. With one topic for the whole catalog, it sends `Catalog.message(event)`, and the subscription adapter runs `Catalog.parse`. Follow what the application already does. The app template uses one topic per event. Ack, retry, prefetch, and consumer groups stay on that adapter. The application sets `maxDeliveries` on `subscribe`. The adapter enforces it. The lease stays on the adapter.

## 5. Gateway

Identify how a caller outside the process reaches the use case. The common surface is HTTP in an RPC shape: one path per use case, such as `POST /posts` and `POST /posts/:id/publish`. REST, websockets, and gRPC are the same kind of edge when the story needs them.

Use the gateway the application already has. Do not add a second one. When there is none, follow `examples/app-template`, which defines a ts-pf contract and serves it over HTTP.

The route builds the call context, calls `execute`, and maps failures to the reply. When the context carries an actor, the route proves the caller first and puts the app's actor on the context. A use case never receives a token or a session id. `@hexok/auth` provides the `Authenticator` port, sessions, and `resolving`, the seam from a proven identity to the app's actor. Only the route and the entry point import it. A missing entity is a 404. `CodedError` code `VALIDATION` is a client error, and `data.issues` names the fields. Use one status for it across the application. The app template replies 422. A catalog conflict, such as an already published post, is a 409. The catalog does not contain status codes.

Add the use case to `features/<feature>/compose.ts`, which constructs the feature's use cases and handlers from ports. The composition root constructs adapters, awaits `start` on each, and passes them to `compose`. Serve traffic only after every `start` resolves. On shutdown, await `stop` in the reverse order. An adapter that holds a connection, such as the Redis adapters, follows the lifecycle in [adapter.md](adapter.md). A use case instance is long-lived. Context is an argument to `execute`, not a field set per request.

## 6. Where handlers run

Skip this step when there is no handler.

Decide whether each handler shares the API process. Share it when the work is small, or when no adapter can publish in one process and subscribe in another.

Add a background-worker entry point when the handler does heavy work and a distributed publish/subscribe adapter exists. The API entry publishes. The worker entry awaits `start` on the subscription adapter, awaits `subscribe` for each handler, and runs them. A `subscribe` that is not awaited can miss the first messages. The two processes use the same catalog. The worker parses the wire message, then calls `handle`.

Do not add a broker only to create a second process. Do not move the handler's work back into `execute`.

## 7. Tests and checks

Put each test beside the file it tests. Build the feature through its `compose` with the in-memory fakes from `testing/`. Cover the story, each refusal, a caller who may not do it, and a handler that receives the same event twice.

Then walk the list under "Check your work" in [architecture.md](architecture.md), and run `npx hexok check` and the project's lint, type check, and tests.
