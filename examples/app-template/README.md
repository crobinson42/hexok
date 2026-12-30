# App template

A blog API with two Node processes sharing Redis.

`SavePost` creates or updates a post and assigns an id when the caller omits one. `PublishPost` and `UnpublishPost` use `PostEntity`. `PublishPost` takes `emailSubscribers` and an optional `publishAt`. With no `publishAt`, or a time that is not in the future, it publishes now and emits `PostPublishedEvent`. A future `publishAt` stores status `scheduled` and emits nothing. `PublishDuePosts` publishes those posts once `publishAt` has passed, using the stored `emailSubscribers` flag. `UnpublishPost` publishes `PostUnpublishedEvent` for a live post. On a scheduled post it cancels the time and emits nothing. The worker `EmailSubscribersHandler` loads subscribers when that flag is true and sends on each subscriber's channels through `EmailSender` and `SmsSender`. `EmailUnpublishedHandler` does the same with a removal subject. `SubscriberReminder` lists subscribers and sends its own reminder once a day. `SubscribeToPosts` stores an email and a channel list (`email`, `sms`, `webhook`, or a combination) and publishes `SubscriberJoinedEvent` only for a new address. Omitted `channels` means email. SMS requires `phone`. Webhook requires `url`. The app generates a `whsec_` secret with `generateSecret()` and returns it on the subscriber. A product shows that secret once and encrypts it at rest. This template returns it on every subscribe for that email. A second subscribe does not change channels, the URL, or the secret. `channels: ["webhook"]` sends no email and no SMS. The subscribe key is `(organizationId, email)`. HTTP calls `checkUrl` before save, with the same `httpsOnly` and `allowPrivate` as the worker, and does not start the sender. `WelcomeSubscriberHandler` reads the joined event and sends on those channels. A rejected email is logged and the list continues. `Unavailable` and `RateLimited` from mail still throw, so the queue retries. Any SMS error is logged. Each send sets an idempotency key from the event and the subscriber id, not the address. Resend dedupes on that key. Mailgun does not.

Signed-in use cases extend `AuthenticatedUseCase`. Every call passes `AuthenticatedCtx`, `{ caller: { userId } }`. The family guard throws `SignInRequired` when `caller` is missing, so `execute` treats it as present. Login, create user, and subscribe extend `PublicUseCase`. That family passes `PublicCtx`, `{ caller?: { userId } }`. HTTP builds that bag from the `Authorization` header. No `caller` is an anonymous request. Use cases never import `@hexok/auth`, and the caller carries no token or session id. `Login` checks the password, loads the user, and returns the caller. A missing user is `InvalidCredentials`. The gateway calls `toJwt`, which stores a session id and signs it. `fromJwt` reads that id and loads the caller before a procedure runs. `Logout` does not see the token. The gateway calls `revoke`. `WhoAmI` returns the user, including `organizationIds`. The session still stores `{ userId }`. `CreateUser` stores an identity. It does not set a password. `CreateOrganization` adds the caller as a member. `AddMember` refuses `NotAMember` when the caller does not belong to the organization. Posts and subscribers store `organizationId`. `SavePost`, `PublishPost`, and `UnpublishPost` take `Membership` on `deps` and refuse `NotAMember` when the caller does not belong to that organization. `Membership` lives in `shared/services/`, because posts and organizations both use it. It is not a port. Redis does not implement it. Subscribe stays public and names the organization. The post does not store the caller. `StaticCredentials` accepts `ada` and `bea`, both with password `password`. HTTP seeds those users and organization `hexok` when they are missing. A product replaces the credentials adapter and stores a hash. Each API command and query declares an input schema next to its class, such as `publishPostInput`, and passes it as `{ input }` to its family. `AuthenticatedUseCase` checks the caller and then calls `.parseInput()`. `PublicUseCase` calls `.parseInput()`. So `execute` receives the schema output. Callers of `execute` see that same type. `emailSubscribers` defaults to false. Omitted `channels` arrive as `['email']`. `phone` and `url` are trimmed. A bad shape throws `VALIDATION` with the schema issues. The RPC contract uses the same schema, so a bad request fails with 422 before the use case runs. ts-pf types a procedure input as the schema output, so a typed client passes `emailSubscribers` and `channels`. A JSON body may omit them. Business rules, such as SMS requiring a phone, stay in `execute` as `DomainError`.

Internal use cases extend `InternalUseCase` and live in `api/internal/`. Scheduled use cases extend `ScheduledUseCase(token, schedule)`. `execute` accepts only the context from `InternalUseCase.call()`. That context carries a symbol private to `shared/internal-use-case.ts`. The guard rejects any other context, so a request body cannot call these use cases. `registration()` builds the cron job and passes `InternalUseCase.call(signal)` on each tick. The signal aborts before the lock expires. A tick stops when it sees that. The worker calls `schedule.register(reminder.registration())`.

`features/<feature>/compose.ts` builds that feature's services, use cases, handlers, and jobs from ports. `composition/http.ts` and `composition/worker.ts` build the adapters and shared services, then call each `compose`. HTTP omits delivery, so it never reads the mail or SMS env. The worker passes delivery and receives the handlers and `SubscriberReminder`. `edge/contract.ts` is the [ts-pf](https://github.com/crobinson42/ts-pf) contract. `apiContract` lists each procedure with its use case input schema and its output schema. Every procedure declares the same client-facing domain errors. `edge/api-app.ts` implements it. Each procedure calls one use case. `edge/http-handler.ts` serves `apiContract` at `/rpc`. It is one fetch function, so srvx, Bun, Deno, or Hono can host it. `composition/http.ts` starts it with srvx. Each domain event goes to its own Redis stream through `@hexok/queue`. The topic is the event token (`posts.published`, `posts.unpublished`, `subscribers.joined`). The payload is the event payload. Webhook event types stay `post.published`, `subscriber.post.published`, `subscriber.post.unpublished`, `subscriber.welcome`, and `subscriber.reminder`. `composition/worker.ts` subscribes once per handler. The topic is `handler.event.token`. The consumer group is the handler token (`posts.emailSubscribers`, `posts.emailUnpublished`, `subscribers.welcome`, `posts.postPublishedWebhook`, `posts.subscriberPostPublishedWebhook`, `posts.subscriberPostUnpublishedWebhook`), unless the handler class sets `static group`. Same group on one topic competes. The worker throws when two handler classes share a topic and group. A different group gets its own copy. `handler.event.parse` validates the payload. A payload that `parse` throws on is logged, parked in the worker's `MemoryQuarantine` with `source` `domain-events`, `operation` `deliver`, and `subject` `topic:id`, and dropped, so it is not retried. That park is in process memory, and a restart loses it. A deployment passes a durable `Quarantine`. When the park fails, the delivery throws and the queue retries it. A thrown `handle` retries until `maxDeliveries`. The worker passes `'unlimited'` because its quarantine is in-process. A finite ceiling would acknowledge the entry and park it somewhere that does not survive a restart. HTTP does not send mail.

`ScheduleCoordinator` runs `subscriber-reminder` daily at `0 0 * * *` UTC, and `publish-due-posts` every minute. The queues clean themselves, so no job does that. `keepUnfinishedFor` on each queue says how long a message waits for its handlers. A Redis lock keeps two workers from both running the same tick. Missed ticks are not replayed. `publish-due-posts` loads every scheduled post with `publishAt` at or before now, so a missed minute is caught on the next tick.

The worker sends webhooks with `@hexok/webhooks`. `PostPublishedWebhookHandler` reads `PostPublishedEvent` and publishes `PostPublishedWebhook` from `data/events/webhook-events.ts`. That catalog is separate from `DomainEvents`, so `emailSubscribers` never reaches a customer endpoint. The `eventId` is `post.published:<postId>`, so a retried handler sends the same `webhook-id`. The env endpoint lives in `MemoryWebhookEndpoints`. A product replaces that store with its own. `WEBHOOK_URL` and `WEBHOOK_SECRET` register one endpoint for `post.published` on organization `hexok`. Generate a secret with `generateSecret()`. `WEBHOOKS_ALLOW_PRIVATE=1` allows plain http and private addresses, for a receiver on this machine. The hooks log each delivery and failure, and disable an endpoint that answers 410. The sender runs on its own `RedisQueue` with the `webhooks:` prefix, one hour of retention, and a 35 second `stopTimeoutMs`. The worker starts it before the domain queue and stops it after, because domain handlers publish to it. A subscriber who chooses `webhook` is a separate endpoint, read from the subscriber store by `BlogWebhookEndpoints`. The env endpoint is not one of them. It stays on `post.published`. Subscriber endpoints receive `subscriber.post.published`, `subscriber.post.unpublished`, `subscriber.welcome`, and `subscriber.reminder`. `SubscriberPostPublishedWebhookHandler` publishes once when `emailSubscribers` is true. Its `eventId` is `subscriber.post.published:<postId>`, not the product event's id, so a receiver does not dedupe one against the other. `SubscriberPostUnpublishedWebhookHandler` publishes once. `WelcomeSubscriberHandler` publishes to that subscriber's id. `SubscriberReminder` publishes once per organization that has subscribers, then sends email and SMS. The endpoint port fans out. A 410 sets `webhookDisabled`, and `get` then returns null.

Only the worker sends mail and SMS, so only the worker entry parses the mail and SMS config. `composition/http.ts` and `composition/worker.ts` each read `process.env` once and pass that record to `config/`. Factories take the parsed values. HTTP does not parse mail, SMS, or `WEBHOOK_URL`. Mail defaults to Resend. `RESEND_API_KEY` and `FROM_EMAIL` are required. `RESEND_SANDBOX=1` rewrites recipients to `delivered@resend.dev`. `EMAIL_PROVIDER=mailgun` needs `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, and `FROM_EMAIL`. SMS defaults to the console. `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` select Twilio. Each process keeps its own `MemoryQuarantine`. The Redis queue, Resend, Mailgun, and Twilio adapters park outages there. Console SMS does not. A park in the worker is not visible to HTTP. `SENTRY_DSN` and `NEW_RELIC_LICENSE_KEY` add those loggers beside JSON lines on stdout. Vendor SDKs load only when that env is set.

`npm run lint` also runs `hexok check`, which fails when a file is in the wrong directory or imports the wrong layer. This template runs it from the repository. In your own project the script is `biome check . && hexok check`.

The package is one tree with four role folders. A feature folder holds that feature's use cases, handlers, jobs, ports, and `compose.ts`.

```
src/domain/data/          entities, schemas, events, errors
src/app/shared/           ports and families used by more than one feature
src/app/features/         one folder per feature
src/infra/adapters/       Redis, queue, auth, SMS, webhooks
src/infra/testing/        in-memory fakes
src/servers/composition/  composition root, HTTP, and the worker
src/servers/config/       parses the environment into typed values
src/servers/edge/         API contract, procedures, error mapping, HTTP handler

src/app/shared/
  authenticated-use-case.ts    AuthenticatedUseCase
  public-use-case.ts           PublicUseCase
  internal-use-case.ts         InternalUseCase
  scheduled-use-case.ts        ScheduledUseCase

src/app/shared/services/
  membership.ts                requireOrgMember: load the user, run User.requireMember

src/app/features/
  auth/compose.ts
  auth/api/commands/           login, logout
  auth/api/queries/            who-am-i
  users/api/commands/          create-user
  users/api/queries/           get-user
  organizations/api/commands/  create-organization, add-member
  organizations/api/queries/   list-mine
  posts/api/commands/          save, publish, unpublish
  posts/api/internal/          commit-published
  posts/event-handlers/        email and SMS after publish and unpublish, webhooks
  posts/scheduled/             publish-due-posts
  subscribers/api/commands/    subscribe
  subscribers/event-handlers/  welcome after subscribe
  subscribers/scheduled/       subscriber-reminder

src/servers/composition/
  http.ts                      HTTP process entry
  worker.ts                    worker process entry
  maintenance.ts               follows the maintenance switch
  maintenance-only.ts          503 process entry, for when HTTP is stopped
  shutdown.ts                  stop on SIGINT and SIGTERM

src/servers/edge/
  contract.ts                  apiContract, shared with TypeScript clients
  api-app.ts                   createApiApp
  http-handler.ts              createHttpHandler: /rpc and /healthz as one fetch function
  health.ts                    the /healthz path and response
```

`shared/` holds the API and internal factories. `ScheduledUseCase` lives there so another feature can schedule work without importing `posts`. The worker passes `EmailSender`, `SmsSender`, and `from` through `composePosts` and `composeSubscribers`. It registers `SubscriberReminder` and `PublishDuePosts` on the schedule coordinator. `PublishDuePosts` writes the same domain queue as `PublishPost`. It subscribes each handler with `subscribeHandler` from `adapters/queue/`. `PublishPost` calls `CommitPublishedPost` with `InternalUseCase.call()`. A scheduled use case does that inside `registration()`. The handler does not subscribe itself. The app owns `DomainEvents`. `DomainEventPublisher` is the queue port. Imports inside one feature are relative. Other imports use `#data/*`, `#shared/*`, `#features/*`, and the same form for `testing`, `adapters`, `composition`, `config`, and `edge`.

```bash
redis-server
export REDIS_URL=redis://127.0.0.1:6379
npm run build -w @hexok/app-template
npm run start -w @hexok/app-template
```

The worker sends mail. Install `resend`, and set `FROM_EMAIL` and `RESEND_API_KEY`, before starting it. Names are in `.env.example`. Node does not load that file.

```bash
npm run start:worker -w @hexok/app-template
```

Both processes run `@hexok/preflight` before they do anything else. The first call parses every config, so one run names every variable that is wrong. The second proves that Redis answers. A failure exits with code 1 before the server listens. `GET /healthz` answers `200` while the process runs. It does not check Redis.

`@hexok/maintenance` follows a switch in Redis, under the key `app-template:maintenance`. While it is on, HTTP answers `503` to everything but `/healthz`, and the worker stops its handlers, its schedule, and its webhook sends. Events wait in the queue.

```bash
npm run maintenance -w @hexok/app-template -- on --message "Back at 10:00"
npm run maintenance -w @hexok/app-template -- off
```

`npm run start:maintenance` starts `composition/maintenance-only.ts`, a process that answers the same `503` and needs only `PORT`. Run it in place of HTTP while the application or Redis is stopped.

HTTP and the worker stop on `SIGINT` or `SIGTERM`. HTTP closes its server and stops the session store. Each stops the schedule coordinator, then the queue, then closes Redis. A second signal exits at once.

`REDIS_URL` is required. `PORT` defaults to `3000`. HTTP requires `AUTH_TOKEN_SECRETS`, `AUTH_TOKEN_ISSUER`, and `AUTH_TOKEN_AUDIENCE`, and refuses to start without them. `AUTH_SESSION_IDLE_SECONDS` and `AUTH_SESSION_ABSOLUTE_SECONDS` default to 30 minutes and 8 hours. Names and which ones are required are in `.env.example`. Node does not load that file.

The API is RPC. Every call is `POST /rpc/<procedure path>` with the body `{"input": …}`. A success is `{"ok": true, "output": …}`. A TypeScript client imports the contract type and gets typed inputs, outputs, and errors:

```ts
import { asResult, createClient } from '@ts-pf/client';
import { FetchLink } from '@ts-pf/client-http';
import type { apiContract } from '#edge/contract.js';

const api = createClient<typeof apiContract>(
  new FetchLink({ url: 'http://127.0.0.1:3000/rpc' }),
);
const draft = await api.posts.save({
  organizationId: 'hexok',
  title: 'Hello',
  body: 'First post',
});
const result = await asResult(api.posts.publish({ id: draft.id }));
if (!result.ok && result.error.code === 'PostNotFound') {
  console.log(result.error.data.id);
}
```

Post writes, `users/get`, and organization commands need `Authorization: Bearer <token>` on that client. Subscribe and `users/create` do not.

Any other client posts JSON and reads the same envelope. `@ts-pf/openapi` generates an OpenAPI document for Swift, Kotlin, or other generated clients. This template does not include it.

To add a procedure, add it to `apiContract` with the use case input schema and the domain errors it throws. Then add one handler to `createApiApp`. A missing or extra handler is a type error.

Signed-in procedures need a session token. `auth/login` with `ada` / `password` returns one. Subscribe and `users/create` do not.

```bash
curl -s -X POST http://127.0.0.1:3000/rpc/auth/login \
  -H 'content-type: application/json' \
  -d '{"input":{"userId":"ada","password":"password"}}'

curl -s -X POST http://127.0.0.1:3000/rpc/auth/whoAmI \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'

curl -s -X POST http://127.0.0.1:3000/rpc/auth/logout \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'

curl -s -X POST http://127.0.0.1:3000/rpc/posts/save \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"organizationId":"hexok","title":"Hello","body":"First post"}}'

curl -s -X POST http://127.0.0.1:3000/rpc/posts/publish \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"id":"POST_ID","emailSubscribers":true}}'

curl -s -X POST http://127.0.0.1:3000/rpc/posts/publish \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"id":"POST_ID","emailSubscribers":true,"publishAt":"2026-10-22T18:00:00.000Z"}}'

curl -s -X POST http://127.0.0.1:3000/rpc/posts/unpublish \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"id":"POST_ID"}}'

curl -s -X POST http://127.0.0.1:3000/rpc/subscribers/subscribe \
  -H 'content-type: application/json' \
  -d '{"input":{"email":"ada@example.com","channels":["email"]}}'

curl -s -X POST http://127.0.0.1:3000/rpc/subscribers/subscribe \
  -H 'content-type: application/json' \
  -d '{"input":{"email":"bea@example.com","phone":"+15550001111","channels":["sms"]}}'

curl -s -X POST http://127.0.0.1:3000/rpc/subscribers/subscribe \
  -H 'content-type: application/json' \
  -d '{"input":{"email":"ada@example.com","channels":["webhook"],"url":"https://ada.example/hooks"}}'
```

An error is `{"ok": false, "error": {"code", "message", "data"?}}`. Clients switch on `code`. `edge/domain-error-statuses.ts` gives each `DomainError` code a status, and a new code fails type-check until it has one. Procedures share that map, so a TypeScript client reads typed `data` without a per-procedure list. A use case throws the error. A middleware rethrows it with its code, message, data, and status. Unknown throws and `INTERNAL` are logged. Other errors are not.

| Error | Status |
| --- | --- |
| `BAD_REQUEST`: malformed JSON, or a body without `input` | 400 |
| `PublishAtInvalid`, `ChannelsRequired`, `SmsRequiresPhone`, `WebhookRequiresUrl` | 400 |
| `WebhookUrlRejected`: `checkUrl` refused the URL. `data.reason` is `invalid`, `scheme`, `blocked`, or `unresolved` | 400 |
| `ChannelsInvalid`: a duplicate channel | 400 |
| `Unauthenticated`: a token the authenticator rejects, or a scheme other than `Bearer` | 401 |
| `InvalidCredentials`: `auth/login` with an unknown user, a missing user record, or a wrong password | 401 |
| `SignInRequired`: a signed-in procedure with no caller | 401 |
| `NotAMember`: a post write or a new member for an organization the caller does not belong to | 403 |
| `PostNotFound`, `UserNotFound`, `OrganizationNotFound`, or a procedure that does not exist | 404 |
| `AlreadyPublished`, `NotPublished`, `NotScheduled`, `UserAlreadyExists`, `AlreadyMember` | 409 |
| `VALIDATION`: shape, including a channel name other than `email`, `sms`, or `webhook` | 422 |
| `INTERNAL`: `InternalCallerRequired` and anything else | 500 |

```json
{ "ok": false, "error": { "code": "VALIDATION", "message": "subscribers.subscribe input is invalid", "data": { "issues": [{ "message": "…", "path": ["channels", 0] }] } } }
{ "ok": false, "error": { "code": "PostNotFound", "message": "Post was not found", "data": { "id": "…" } } }
```

`edge/http-handler.ts` reads the caller for each call. `callerContext` takes `Authorization: Bearer <token>` and asks the injected `SessionJwt` who it proves. No header is an anonymous caller. Another scheme, or a JWT that proves no session, is 401 `Unauthenticated` before any procedure runs. Every refusal looks the same to the client. The refusal code is logged and is not sent.

`JwtSessions` is that dependency. `toJwt` stores the caller under a new session id, then signs the id. `fromJwt` reads the id, then loads the caller. `revoke` reads the id, then deletes the session. The HTTP process injects one built from `RedisSessionStore` and `JoseSessionToken`. A test injects the same class with an in-memory store. The token names the session, not the caller. Redis keeps each session under `app-template:session:`. A session ends after 30 minutes idle or 8 hours, whichever comes first.

`auth/login` checks the password and loads the user, then the gateway calls `toJwt`. The response `output.token` is that JWT. `auth/whoAmI` returns that user. `auth/logout` requires a caller, then the gateway calls `revoke`. Other sessions of that user stay open. No use case sees the token.

```bash
export AUTH_TOKEN_SECRETS=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")
export AUTH_TOKEN_ISSUER=app-template AUTH_TOKEN_AUDIENCE=app-template-api
npm run build -w @hexok/app-template
npm run start -w @hexok/app-template
```

With the server running:

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:3000/rpc/auth/login \
  -H 'content-type: application/json' \
  -d '{"input":{"userId":"ada","password":"password"}}' \
  | node -e "let body='';process.stdin.on('data',(chunk)=>body+=chunk);process.stdin.on('end',()=>console.log(JSON.parse(body).output.token))")

curl -s -X POST http://127.0.0.1:3000/rpc/posts/save \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{"organizationId":"hexok","title":"Hello","body":"First post"}}'

curl -s -X POST http://127.0.0.1:3000/rpc/auth/whoAmI \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'

curl -s -X POST http://127.0.0.1:3000/rpc/auth/logout \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```
