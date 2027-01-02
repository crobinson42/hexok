# hexok

Hexagonal TypeScript. Import the primitives from `hexok`: `Schema`, `Entity`, `UseCase`, `Port`, `Adapter`, `Mapper`, `Event`, `EventCatalog`, `EventHandler`, `Errors`. The application owns HTTP, RPC, websockets, gRPC, the object graph, brokers, ack, retry, and consumer groups.

This file is the entry point. It says how to read these docs, lists every `@hexok/*` package (including ones this project has not installed), and links the concept references.

The running shape is a person who creates a blog post and publishes it. Subscribers are emailed afterward. Use the application's real story. The blog is only the shape.

## Where code goes

| You are writing | It is a | It lives in |
| --- | --- | --- |
| Data and its rules | Schema, entity | `data/` |
| One action a caller triggers | Use case | `features/<feature>/api/` |
| Work that follows a fact | Event, event handler | `data/events/`, `features/<feature>/event-handlers/` |
| Work on a schedule | Scheduled use case | `features/<feature>/scheduled/` |
| Shared logic that needs a port | Application service | `services/` |
| A rule across entities, no I/O | Policy, a pure function | `policies/` |
| A contract for I/O, and the I/O | Port, adapter | `ports/`, `adapters/<technology>/` |

Read [hexok/architecture.md](hexok/architecture.md) before you add, move, rename, or review backend code. It has the full table, the layouts, the import rules, the names, and a checklist. `npx hexok check` reports the code that breaks them. Do not bring in another architecture pattern.

## How to use this

1. `ls node_modules/@hexok` lists the installed `@hexok/*` packages. `node_modules/hexok` is the core.
2. Before you write a primitive, read its reference from the Concepts table. Before you use a `@hexok/*` package, read `node_modules/@hexok/<pkg>/README.md`. Both match the installed version.
3. If the task needs a capability whose package is **not** installed, find it in the catalog. Install the port and its adapter in one command, such as `npm i @hexok/queue @hexok/queue-redis`. Then read the README. Do not invent an API from a package name. Do not import a package that the catalog mentions and the project does not depend on.
4. Upgrade a port and its adapters together. `npm ls @hexok/<port>` must list one copy. Two copies break `instanceof` and private-member checks.
5. Without `node_modules` (Yarn PnP): read `packages/hexok/agent/hexok.md` and `packages/<pkg>/README.md` in `github.com/amsof/hexok` at the installed tag, or the latest copies listed at `https://amsof.github.io/hexok/llms.txt`.

## Catalog

Each package's README is its docs page. A row's cue says when to propose the install.

| Package | Adapters | Install when the task needs |
| --- | --- | --- |
| `hexok` | | The primitives. Every project has it. |
| `@hexok/typebox` | | TypeBox 1 schemas. Wrap with `typebox(schema)` or `typeboxDecode(schema)` before `Schema`, `Entity`, or `Event`. |
| `@hexok/queue` | `@hexok/queue-redis` | Work that outlives the request or runs in another process: durable delivery, retry, a worker. `MemoryQueue` in `@hexok/queue` stands in for it in tests. |
| `@hexok/ordered-queue` | `@hexok/ordered-queue-redis` | Process work in order per key and consumer group. Register groups before publishing. Exhausted retries block that key until resolved. |
| `@hexok/broadcast` | `@hexok/broadcast-redis` | Fan-out to every running instance, at most once. Not durable. |
| `@hexok/email` | `@hexok/email-resend`, `@hexok/email-mailgun` | Sending mail through an `EmailSender` port. |
| `@hexok/sms` | `@hexok/sms-twilio` | Sending text messages through an `SmsSender` port. |
| `@hexok/logger` | `@hexok/logger-sentry`, `@hexok/logger-newrelic` | A `Logger` port, in-process adapters, a redacting wrapper, and error and log shippers. |
| `@hexok/quarantine` | | Parking a failed outbound attempt for a later look. |
| `@hexok/rate-limit` | `@hexok/rate-limit-redis` | Limit how often a key may act, such as logins, sends, or API calls. A refusal says how long to wait. `MemoryRateLimiter` limits one process. |
| `@hexok/preflight` | | Startup checks before the server listens: config, database, schema version. Reports every failure at once. |
| `@hexok/maintenance` | `@hexok/maintenance-redis` | Answering 503 from every process during a migration, on any HTTP server, and pausing workers. |
| `@hexok/schedule-coordinator` | `@hexok/schedule-coordinator-redis` | Cron jobs that run once across many instances. |
| `@hexok/auth` | `@hexok/auth-redis` (sessions, one-time codes), `@hexok/auth-jose` (signed tokens) | Proving a credential and resolving the app's own actor. Sessions, and one-time codes for sign-in without a password. The app owns users, roles, and tenants. |
| `@hexok/oauth-server` | `@hexok/oauth-server-oidc-provider`, `@hexok/oauth-server-mongo` | Letting outside apps, such as Claude and ChatGPT, use the API or MCP server for a person who approved it. OAuth 2.1, consent, connections. |
| `@hexok/integration-events` | | An event that another application, deployed on its own, publishes or consumes. |
| `@hexok/webhooks` | | Outbound webhooks: signing, safe sends, retries over `@hexok/queue`. |
| `@hexok/catch-up` | | Repairing a read model or search index that missed an event, and filling a new one. |
| `@hexok/opensearch` | | Writing your own search adapter on OpenSearch: copies of rows kept right, an index for each shape. |
| `@hexok/ioredis-lifecycle` | | Writing your own Redis adapter. Redis adapters in this catalog already use it. |

## Concepts

Read the reference before you write that concept. An application service is not a primitive.

| Concept | Reference | Place |
| --- | --- | --- |
| Schema | [hexok/schema.md](hexok/schema.md) | Domain. The shape of stored data and event payloads. |
| Entity | [hexok/entity.md](hexok/entity.md) | Domain. One stored thing and its rules. |
| Error | [hexok/error.md](hexok/error.md) | Domain. Named refusals, the error map, and `CodedError` `VALIDATION`. |
| Event | [hexok/event.md](hexok/event.md) | Domain. A fact the use case records. |
| EventCatalog | [hexok/event-catalog.md](hexok/event-catalog.md) | Domain. The set of events, and the conversion to a wire message. |
| UseCase | [hexok/use-case.md](hexok/use-case.md) | Application. One caller action. `UseCase.context` is in that file. |
| Application service | [hexok/application-service.md](hexok/application-service.md) | Application. Shared logic that needs a port. Not a primitive. |
| Port | [hexok/port.md](hexok/port.md) | Application. The contract a use case or handler calls. An I/O seam. |
| EventHandler | [hexok/event-handler.md](hexok/event-handler.md) | Application. Work that follows one event. |
| Integration events | [hexok/integration-events.md](hexok/integration-events.md) | Contract between applications. Read it when another application that deploys on its own publishes or consumes the event. From `@hexok/integration-events`. |
| Adapter | [hexok/adapter.md](hexok/adapter.md) | Interface adapter. The current implementation of one port. |
| Mapper | [hexok/mapper.md](hexok/mapper.md) | Interface adapter. Read it when the stored document is not the domain props. |

Dependencies point inward. Domain code does not import a database client, a queue, an HTTP library, or a mail SDK. Use cases and handlers depend on ports and, when several stories share a load-then-rule script, application services. Adapters implement ports. An application service is not a port. A gateway calls use cases.

## Build a feature

Read [hexok/build-a-feature.md](hexok/build-a-feature.md) before you edit files. Walk thought, research, and plan, then implement in this order: user story; entities and schemas; use cases and ports; side effects and events; event handlers; adapters; gateway; where handlers run; tests and checks. Mark each plan item `exists` or `add`. Read the matching concept reference at the start of each step.

Read [hexok/conventions.md](hexok/conventions.md) before you write or review hexok code. It holds the `deps` and `config` rules, token names, context families, and input parsing.
