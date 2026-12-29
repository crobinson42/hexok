# App template architecture

Review copy. On approval, save this document to `docs/plans/app-template-architecture.md` before any code change. Then implement in the order below. Do not start code during review.

The rules file is `grouptrip/Claude outputs/architecture-rules.md`. The template stays one package. Rule 4 already allows that: infra directories live inside the one package, the API layer in `edge/`, process entries in `composition/`.

## Scope gate for the hexok change

Item 1 adds public API on `hexok`. The user asked for that change.

1. The bug is in the primitive. A family guard can validate `spec.input` and then has no way to hand the parsed value to `execute`. An application can parse again inside `execute`, but the guard still discards the value, so a default or transform never reaches the method the guard already parsed.
2. The smallest extension is a guard result that replaces `input`, plus `.parseInput()` which does that with `spec.input`. No new package, no vendor type.
3. It uses Standard Schema, which hexok already depends on. Applications keep their schema library.
4. Adding it is intentional. This plan is the design. Implementation waits for approval.

The change is opt-in and backward compatible. Changeset: `hexok` minor. Examples and docs need no changeset. The skill ships inside the `hexok` package, so the skill edits ride that changeset.

## 1. Hexok input change

### What is wrong

`installExecute` always calls the method with the caller's argument. `validInputGuard` in the template validates and throws away `parsed.value`. `execute` is annotated with `z.infer` (the output). Callers are checked against that output. A `.default()` or `.trim()` makes the annotation a lie: the caller may omit a field the body thinks is present, and the body never sees the parsed value.

`Infer` in hexok is the schema output. `StandardSchemaV1.InferInput` exists and is not re-exported as a value-level helper. Zod 4 is what the template and the hexok tests use.

### What TypeScript can and cannot do

A single overridden method has one visible signature. Callers and the method body share it, unless the author writes overloads. The implementation signature is hidden from callers. This was checked against the repo's TypeScript and Zod 4:

- Two overloads work. Callers see `z.input`. The body sees `z.output`. `execute({})` is legal when `name` has `.default('anon')`. The body sees `name: string`. A bad `name: number` is rejected.
- A subclass that writes only the output signature shows that output to callers. The lie comes back. TypeScript treats method parameters as bivariant, so the base class cannot force the subclass to keep the input overload.
- A concrete `execute` plus a protected `run` does not infer the subclass return type (`Promise<never>` or a compile error on `ReturnType<this['run']>`). A public `run` does infer `Promise<{ id: string }>`, and it also lets callers skip the guards.

So full typing is achievable. It is not automatic from one signature. The author writes two signatures. The runtime passes the parsed value, so the hidden signature is the truth.

### API

Guards may replace the input. Later guards, hooks, and `execute` see the replacement. A guard that returns `void` leaves the current input alone.

```ts
type GuardResult = void | { readonly input: unknown };

type Call<Ctx, Spec> = {
  readonly ctx: Ctx;
  readonly spec: Spec;
  readonly token: string;
  /** Current input. After a guard returns `{ input }`, later stages see that value. */
  readonly input: unknown;
};

interface ContextFactory<Ctx, Spec> {
  guard(
    guard: (
      call: Call<Ctx, Spec>,
    ) => GuardResult | Promise<GuardResult>,
  ): ContextFactory<Ctx, Spec>;

  /**
   * Appends a guard that validates `spec.input` and replaces `input` with the
   * schema output. Available only when `Spec` has `input: StandardSchemaV1`.
   * A second call throws `hexok: UseCase input is already parsed`.
   */
  parseInput(
    this: Spec extends { input: StandardSchemaV1 }
      ? ContextFactory<Ctx, Spec>
      : never,
  ): ContextFactory<Ctx, Spec>;
}
```

`parseInput` is that guard. It reads `call.spec.input`, runs `validate`, throws `validationError(\`${token} input is invalid\`, issues)` on failure, and returns `{ input: parsed.value }`. Async schemas still throw `hexok: async schemas belong at the application edge`.

`composeGuard` threads replacements. The next guard receives the replaced input. If the next guard returns `void`, the previous replacement stands. If it returns `{ input }`, that value wins. Detection is `'input' in result`, so a parsed `undefined` is kept.

Pipeline for a family that calls `.parseInput()`: guards in registration order (parse included), then `preExecute`, then the method with the replaced input, then the rest of the hooks unchanged. Hooks on that family see the parsed input. Families that do not call `.parseInput()` and whose guards return `void` keep today's behavior: the method receives the caller's argument.

Export `InferInput` next to `Infer`:

```ts
export type InferInput<S extends StandardSchemaV1> =
  StandardSchemaV1.InferInput<S>;
```

`Infer` stays the output type.

Plain `UseCase(token)` does not wrap `execute` and does not parse. No change.

### How a parsing use case is written

The class static still holds the member schema (`FindUsers.input` is `typeof querySchema`, as today). The family spec stays `StandardSchemaV1`, so a family guard cannot see one member's input type. The two signatures on the subclass carry it.

```ts
const AuthenticatedUseCase = UseCase.context<
  ApiCtx,
  { input: StandardSchemaV1 }
>()
  .parseInput()
  .guard(requireCaller);

class PublishPost extends AuthenticatedUseCase('posts.publish', {
  input: publishPostInput,
}) {
  override async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: InferInput<(typeof PublishPost)['input']>,
  ): Promise<PostEntity>;
  override async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: Infer<(typeof PublishPost)['input']>,
  ): Promise<PostEntity> {
    // input.emailSubscribers is boolean when the schema defaults it
  }
}
```

Callers of `execute` are checked against `InferInput`. The body is checked against `Infer`.

### Migration for existing hexok users

No change is required. Existing guards return `void`. Existing `execute` annotations stay the caller-facing types. The test "the caller argument unchanged" stays for that path.

To opt in:

1. Add `.parseInput()` on the factory. Put it where the hand-rolled validate-and-discard guard was. Drop that guard.
2. Add the `InferInput` overload above the existing implementation signature.
3. Point the implementation parameter at `Infer` (output), not at a hand-copied shape.
4. Call `.parseInput()` once.

### Template follow-through

`AuthenticatedUseCase` and `PublicUseCase` call `.parseInput()` then their other guards. `validInputGuard` is deleted. The comment and the README sentence that forbid defaults and transforms are deleted.

Show the new path on the two defaults the code already applies:

- `publishPostInput.emailSubscribers` becomes `z.boolean().default(false)`. `execute` stops using `=== true`. Omitted, `false`, and `true` stay the same. A non-boolean still fails validation.
- `subscribeToPostsInput.channels` becomes `z.array(notificationChannelSchema).default(['email'])`. Omitted channels arrive as `['email']`. An empty array still hits `ChannelsRequired` in `execute`. Duplicates still hit `ChannelsInvalid`. Do not switch those to `VALIDATION`.
- `phone` and `url` use `.trim()` where `execute` already trims. Empty-after-trim still throws `SmsRequiresPhone` and `WebhookRequiresUrl`.

`InternalUseCase` does not call `.parseInput()`. `CommitPublishedPost` keeps a TypeScript input. It has no schema and no guard bug.

### Tests in hexok

Keep the current guard tests. Add:

- A guard that returns `{ input }` changes what `execute` and a later guard receive.
- A guard that returns `void` does not clear an earlier replacement.
- `.parseInput()` applies `.default()` and `.trim()`, and a second `.parseInput()` throws.
- `expectTypeOf` on the overload pair: parameters of the public signature are the input type; a value that only satisfies the output type and not the input type is not required of callers. One case is `z.string().trim().default('anon')`, called as `execute(ctx, {})`.
- A family that does not call `.parseInput()` still passes the raw argument through, including a transform schema.

### Docs that describe "the method receives the same value"

Update in the same step, because this is primitive behavior:

- `packages/hexok/skills/hexok/references/use-case.md`
- `packages/hexok/skills/hexok/SKILL.md` bullet that says hexok does not run a static `input` schema
- `packages/docs/src/content/docs/concepts/use-case/context.md`
- `packages/docs/src/content/docs/index.md` (the context paragraph)
- root `README.md` (the context paragraph)

Say: hexok does not parse unless the factory calls `.parseInput()` or a guard returns `{ input }`. When it does, later stages see the schema output.

## 2. Layout, names, and composition

### Decisions that override a rule sentence

These are explicit. They are not silent.

- **One package.** Rule 3's two-package split does not apply. No `src/index.ts` barrel. Subpath imports are how adapters and `edge/` reach use cases, ports, and data. Rule 8's "main export" is that import surface.
- **Internal use cases live in `api/commands/` or `api/queries/`.** (Replaced on 2026-12-28: they live in `api/internal/`. See `packages/hexok/agent/hexok/architecture.md`.) The user required this. It overrides the rule 4 sentence "api/ holds only use cases a caller invokes." Exposure stays on the base class (`InternalUseCase`, `ScheduledUseCase`). `posts/internal/` is deleted.
- **`ScheduledUseCase`, `AuthenticatedUseCase`, `PublicUseCase`, and `InternalUseCase` live in `shared/`.** They are base classes, not feature behavior. Putting `ScheduledUseCase` under `posts/` would make the next feature import `posts`. A comment in `shared/scheduled-use-case.ts` states that. This is the allowed deviation from "do not promote until a second consumer."

### Names

Class names stay. They already say what the file does (`PublishPost`, `WhoAmI`, `SubscriberReminder`). Tokens change as below. Port tokens stay PascalCase (`PostRepository`, `Credentials`). Rule 1's `<feature>.<action>` shape does not fit a port, whose token is the contract name `Port()` already uses.

`internalCallCtx()` becomes `InternalUseCase.call(signal?)`. One value export. The private symbol stays in that module. `InternalCtx` stays a type export on the same file.

Context types rename with the factories: `PublicCtx`, `AuthenticatedCtx`. `ApiSpec` becomes `InputSpec` and lives in `shared/authenticated-use-case.ts`. `PublicUseCase` imports that type. Both families use it.

#### Use case tokens

| Class | Token |
| --- | --- |
| `Login` | `auth.login` |
| `Logout` | `auth.logout` |
| `WhoAmI` | `auth.whoAmI` |
| `CreateUser` | `users.create` |
| `GetUser` | `users.get` |
| `CreateOrganization` | `organizations.create` |
| `AddMember` | `organizations.addMember` |
| `ListMine` | `organizations.listMine` |
| `SavePost` | `posts.save` |
| `PublishPost` | `posts.publish` |
| `UnpublishPost` | `posts.unpublish` |
| `CommitPublishedPost` | `posts.commitPublished` |
| `PublishDuePosts` | `posts.publishDue` |
| `SubscribeToPosts` | `subscribers.subscribe` |
| `SubscriberReminder` | `subscribers.remind` |

#### Handler tokens

Rule 1 applies the same shape to handlers. The action is the file name in camelCase.

| Class | Token |
| --- | --- |
| `EmailSubscribersHandler` | `posts.emailSubscribers` |
| `EmailUnpublishedHandler` | `posts.emailUnpublished` |
| `PostPublishedWebhookHandler` | `posts.postPublishedWebhook` |
| `SubscriberPostPublishedWebhookHandler` | `posts.subscriberPostPublishedWebhook` |
| `SubscriberPostUnpublishedWebhookHandler` | `posts.subscriberPostUnpublishedWebhook` |
| `WelcomeSubscriberHandler` | `subscribers.welcome` |

Cron `name` fields stay `subscriber-reminder`, `publish-due-posts`, and `queue.maintain`. Those are coordinator job names, not use-case tokens.

#### Event tokens

**Domain events take the feature name.** The fact belongs to that feature, and the use-case tokens will use the same prefix. Queue topics are these strings, so this changes the stream names in the template. Nothing outside the repo consumes them.

| Event | Token |
| --- | --- |
| `PostPublishedEvent` | `posts.published` |
| `PostUnpublishedEvent` | `posts.unpublished` |
| `SubscriberJoinedEvent` | `subscribers.joined` |

Catalog map keys stay `postPublished`, `postUnpublished`, `subscriberJoined`. The skill already says the map key and the token are different strings.

**Webhook tokens stay as they are.** They are the customer-facing event type on a separate catalog (`post.published`, `subscriber.post.published`, `subscriber.post.unpublished`, `subscriber.welcome`, `subscriber.reminder`). Forcing them onto `posts.*` would make the wire name and the domain topic the same shape for different payloads. Keeping `post.published` on the webhook and moving the domain event to `posts.published` also removes the current footgun: both catalogs use the string `post.published` today. `eventId` values that embed the webhook token (`post.published:<postId>`, and the subscriber ones) stay on the webhook token. The README says that.

### Ports by narrowest scope

| Port | Lives in | Why |
| --- | --- | --- |
| `PostRepository` | `features/posts/ports/post-repository.ts` | Only posts use it |
| `Credentials` | `features/auth/ports/credentials.ts` | Only login |
| `CheckWebhookUrl` | `features/subscribers/ports/check-webhook-url.ts` | Only subscribe. Stays a function type. |
| `SessionJwt` | `features/auth/ports/session-jwt.ts` | The edge's session contract. Moved out of the jwt adapter so `edge/` does not import an adapter. |
| `UserRepository` | `shared/ports/user-repository.ts` | auth, users, organizations, posts |
| `OrganizationRepository` | `shared/ports/organization-repository.ts` | organizations, posts, subscribers |
| `SubscriberRepository` | `shared/ports/subscriber-repository.ts` | subscribers and posts handlers |
| `DomainEventPublisher` | `shared/ports/domain-event-publisher.ts` | posts and subscribers |
| `WebhookPublisher` | `shared/ports/webhook-publisher.ts` | posts handlers and subscribers |

`Membership` stays a class and moves to `features/posts/services/membership.ts`. Only save, publish, and unpublish use it. Not a port. Not shared.

`CheckWebhookUrl` leaves `subscribe.ts`. A use case file exports the class, its input schema, and its input and output types.

### Composition

Delete `createApi`. Each feature has one `compose.ts`. The function never constructs an adapter. It constructs that feature's service, use cases, handlers, and jobs, and passes each constructor only the deps that class uses.

`PublishPost` and `PublishDuePosts` stop doing `new CommitPublishedPost`. `composePosts` constructs `CommitPublishedPost` and passes it on `deps`. The constructor then shows what the class calls.

HTTP must not read mail or SMS env. That stays true. `composePosts` and `composeSubscribers` are overloaded on an optional `delivery` object (email, SMS, from-address, logger, webhooks, subscribers). Without `delivery`, the return value has the commands, queries, and jobs that do not send. With `delivery`, it also has the handlers and `SubscriberReminder`. One function, one export. The worker calls the delivery overload. HTTP calls the other. A throwing mail stub is not added.

```ts
export function composePosts(deps: PostsDeps): PostsCore;
export function composePosts(
  deps: PostsDeps & { delivery: PostDelivery },
): PostsCore & PostsDelivery;
```

`composeAuth`, `composeUsers`, and `composeOrganizations` have no delivery split.

The composition root is `composition/runtime.ts` plus the two process entries. `createRuntime` builds Redis, repositories, the domain queue, the schedule coordinator, the logger, and quarantine. `composition/http.ts` builds sessions, credentials, and the webhook URL checker, calls each feature `compose` without delivery, and starts HTTP. `composition/worker.ts` builds delivery and webhooks, calls `compose` with delivery, subscribes handlers, and registers jobs. No business rules in those files.

There is no shared service for the root to build. Membership is created inside `composePosts`.

### Tests and the "never construct by hand" rule

Entity tests still construct entities. Adapter tests still construct adapters. Fakes move to `testing/` and tests construct those fakes. Use cases, handlers, jobs, and services are built only by `compose`. The helpers in `app.test.ts` that call `new SavePost` and `new GetUser` go away.

`src/app/app.test.ts` stays one suite and moves to `src/edge/blog-api.test.ts`. It is the cross-feature API test, which the rules allow to be named for what it protects. It is not split into per-use-case files in this change. Splitting a 2,000-line suite is a separate risk. The suite calls `compose` and imports fakes from `#testing/`.

In-memory classes extracted from that suite, one per file:

- `testing/in-memory-posts.ts`
- `testing/in-memory-users.ts`
- `testing/in-memory-organizations.ts`
- `testing/in-memory-subscribers.ts`
- `testing/recording-domain-events.ts`
- `testing/recording-email.ts`
- `testing/recording-sms.ts`
- `testing/recording-webhooks.ts`

`MemoryWebhookEndpoints` stays an adapter. Production uses it. `StaticCredentials` stays an adapter. The demo user map moves out of that file so the class file has one value export.

No `testing/index.ts` barrel. `#testing/*` is the testing entry. Production files cannot import it. That is the separate testing entry the rules ask for, without a barrel.

### Subpath imports

`package.json` `imports`, and the same map in a way TypeScript and Vitest can see source while `node dist` sees emit:

```json
"imports": {
  "#data/*": {
    "hexok-source": "./src/data/*",
    "default": "./dist/data/*"
  },
  "#shared/*": {
    "hexok-source": "./src/shared/*",
    "default": "./dist/shared/*"
  },
  "#features/*": {
    "hexok-source": "./src/features/*",
    "default": "./dist/features/*"
  },
  "#testing/*": {
    "hexok-source": "./src/testing/*",
    "default": "./dist/testing/*"
  },
  "#adapters/*": {
    "hexok-source": "./src/adapters/*",
    "default": "./dist/adapters/*"
  },
  "#composition/*": {
    "hexok-source": "./src/composition/*",
    "default": "./dist/composition/*"
  },
  "#config/*": {
    "hexok-source": "./src/config/*",
    "default": "./dist/config/*"
  },
  "#edge/*": {
    "hexok-source": "./src/edge/*",
    "default": "./dist/edge/*"
  }
}
```

The user named `#data`, `#shared`, and `#features`. The other five are there so a cross-tree import is a subpath everywhere, not only inside the domain folders. Relative imports stay inside one feature, and inside one of `data/`, `shared/`, `testing/`, `adapters/<technology>/`, `composition/`, `config/`, and `edge/`.

TypeScript `customConditions` includes `hexok-source`. Vitest resolve conditions put `hexok-source` first. Emitted specifiers stay `#data/entities/post.js`. Node running `dist` uses the `default` condition and loads `dist`.

Scripts:

- `start` → `node dist/composition/http.js`
- `start:worker` → `node dist/composition/worker.js`

### File moves

Every path is under `examples/app-template/src/`. Tests move with their source.

#### Data

| From | To |
| --- | --- |
| `domain/entities/organization.ts` | `data/entities/organization.ts` |
| `domain/entities/post.ts` | `data/entities/post.ts` |
| `domain/entities/post.test.ts` | `data/entities/post.test.ts` |
| `domain/entities/subscriber.ts` | `data/entities/subscriber.ts` |
| `domain/entities/user.ts` | `data/entities/user.ts` |
| `domain/entities/user.test.ts` | `data/entities/user.test.ts` |
| `domain/errors/domain.ts` | `data/errors/domain.ts` |
| `domain/events/domain-events.ts` | `data/events/domain-events.ts` |
| `domain/events/post-published.ts` | `data/events/post-published.ts` |
| `domain/events/post-unpublished.ts` | `data/events/post-unpublished.ts` |
| `domain/events/subscriber-joined.ts` | `data/events/subscriber-joined.ts` |
| `domain/schemas/organization.ts` | `data/schemas/organization.ts` |
| `domain/schemas/post.ts` | `data/schemas/post.ts` |
| `domain/schemas/user.ts` | `data/schemas/user.ts` |
| `domain/schemas/subscriber.ts` | split. `data/schemas/subscriber.ts` keeps `subscriberSchema` and `SubscriberSchema`. `data/schemas/notification-channel.ts` takes `notificationChannels`, `notificationChannelSchema`, and `NotificationChannel`. |
| `domain/events/webhook-events.ts` | split. One class per file: `data/events/post-published-webhook.ts`, `subscriber-post-published-webhook.ts`, `subscriber-post-unpublished-webhook.ts`, `subscriber-welcome-webhook.ts`, `subscriber-reminder-webhook.ts`. `data/events/webhook-events.ts` keeps the catalog class only. `data/events/subscriber-webhook-event.ts` keeps `isSubscriberWebhookEvent`. The token list stays unexported in that file. |
| `callerSchema` from `app/use-cases/context.ts` | `data/schemas/caller.ts` |

No empty `value-objects/` or `constants/`.

#### Shared

| From | To |
| --- | --- |
| `PublicApiUseCase` in `app/use-cases/context.ts` | `shared/public-use-case.ts` |
| `ApiUseCase` in `app/use-cases/context.ts` | `shared/authenticated-use-case.ts` |
| `InternalUseCase` and `internalCallCtx` | `shared/internal-use-case.ts` |
| `app/use-cases/scheduled.ts` | `shared/scheduled-use-case.ts` |
| `app/ports/repos/user-repository.ts` | `shared/ports/user-repository.ts` |
| `app/ports/repos/organization-repository.ts` | `shared/ports/organization-repository.ts` |
| `app/ports/repos/subscriber-repository.ts` | `shared/ports/subscriber-repository.ts` |
| `app/ports/events/domain-event-publisher.ts` | `shared/ports/domain-event-publisher.ts` |
| `app/ports/events/webhook-publisher.ts` | `shared/ports/webhook-publisher.ts` |

#### Features

| From | To |
| --- | --- |
| `app/ports/auth/credentials.ts` | `features/auth/ports/credentials.ts` |
| `SessionJwt` type from `infra/auth/jwt-sessions.ts` | `features/auth/ports/session-jwt.ts` |
| `app/use-cases/auth/api/command/login.ts` | `features/auth/api/commands/login.ts` |
| `app/use-cases/auth/api/command/logout.ts` | `features/auth/api/commands/logout.ts` |
| `app/use-cases/auth/api/command/who-am-i.ts` | `features/auth/api/queries/who-am-i.ts` |
| new | `features/auth/compose.ts` |
| `app/use-cases/users/api/command/create-user.ts` | `features/users/api/commands/create-user.ts` |
| `app/use-cases/users/api/command/get-user.ts` | `features/users/api/queries/get-user.ts` |
| new | `features/users/compose.ts` |
| `app/use-cases/organizations/api/command/create-organization.ts` | `features/organizations/api/commands/create-organization.ts` |
| `app/use-cases/organizations/api/command/add-member.ts` | `features/organizations/api/commands/add-member.ts` |
| `app/use-cases/organizations/api/command/list-mine.ts` | `features/organizations/api/queries/list-mine.ts` |
| new | `features/organizations/compose.ts` |
| `app/ports/repos/post-repository.ts` | `features/posts/ports/post-repository.ts` |
| `app/services/membership.ts` | `features/posts/services/membership.ts` |
| `app/use-cases/posts/api/command/save-post.ts` | `features/posts/api/commands/save-post.ts` |
| `app/use-cases/posts/api/command/publish-post.ts` | `features/posts/api/commands/publish-post.ts` |
| `app/use-cases/posts/api/command/unpublish-post.ts` | `features/posts/api/commands/unpublish-post.ts` |
| `app/use-cases/posts/internal/commit-published-post.ts` | `features/posts/api/commands/commit-published-post.ts` |
| `app/use-cases/posts/event-handlers/*.ts` | `features/posts/event-handlers/` same file names |
| `app/use-cases/posts/scheduled/publish-due-posts.ts` | `features/posts/scheduled/publish-due-posts.ts` |
| new | `features/posts/compose.ts` |
| `CheckWebhookUrl` from `subscribe.ts` | `features/subscribers/ports/check-webhook-url.ts` |
| `app/use-cases/subscribers/api/command/subscribe.ts` | `features/subscribers/api/commands/subscribe.ts` |
| `app/use-cases/subscribers/event-handlers/welcome-subscriber.ts` | `features/subscribers/event-handlers/welcome-subscriber.ts` |
| `app/use-cases/posts/scheduled/subscriber-reminder.ts` | `features/subscribers/scheduled/subscriber-reminder.ts` |
| new | `features/subscribers/compose.ts` |

`SubscriberReminder` moves because it only touches subscribers. It does not load posts.

#### Adapters

| From | To |
| --- | --- |
| `infra/clients/redis-client.ts` | `adapters/redis/redis-client.ts` |
| `infra/repos/redis-posts.ts` | `adapters/redis/redis-posts.ts` |
| `infra/repos/redis-users.ts` | `adapters/redis/redis-users.ts` |
| `infra/repos/redis-organizations.ts` | `adapters/redis/redis-organizations.ts` |
| `infra/repos/redis-subscribers.ts` | `adapters/redis/redis-subscribers.ts` |
| `infra/events/queues/domain-events.ts` | `adapters/redis/queue-domain-event-publisher.ts` |
| `infra/auth/jwt-sessions.ts` | `adapters/auth/jwt-sessions.ts` (class only) |
| `infra/auth/static-credentials.ts` | `adapters/auth/static-credentials.ts` (class only) |
| `demoUsers` from that file | `adapters/auth/demo-users.ts` |
| `infra/auth/demo-tenancy.ts` | split. `adapters/auth/demo-organization.ts`, `adapters/auth/demo-tenancy-users.ts`, `adapters/auth/seed-demo-tenancy.ts` |
| `infra/webhooks/blog-webhook-endpoints.ts` | `adapters/webhooks/blog-webhook-endpoints.ts` |
| `infra/webhooks/blog-webhook-endpoints.test.ts` | same folder |
| `infra/webhooks/memory-webhook-endpoints.ts` | `adapters/webhooks/memory-webhook-endpoints.ts` |
| `infra/webhooks/memory-webhook-endpoints.test.ts` | same folder |
| `infra/services/console-sms.ts` | `adapters/sms/console-sms.ts` |
| `infra/services/console-sms.test.ts` | same folder |

#### Queue subscribe helper

`servers/utils/subscribe-handler.ts` splits by purpose.

| Piece | To |
| --- | --- |
| `subscribeHandler`. `deliver` becomes private. Tests drive it through `MemoryQueue`. | `adapters/queue/subscribe-handler.ts` |
| its test | `adapters/queue/subscribe-handler.test.ts` |
| `assertDistinctHandlerGroups` | `adapters/queue/distinct-handler-groups.ts` |
| the group-collision cases | `adapters/queue/distinct-handler-groups.test.ts` |

This is queue behavior, not Redis and not process startup. The worker calls both. It does not own them.

#### Composition, config, edge

| From | To |
| --- | --- |
| `servers/runtime/index.ts` | `composition/runtime.ts` |
| `servers/runtime/logger.ts` | `composition/logger.ts` |
| `servers/runtime/email.ts` | `composition/email.ts` |
| `servers/runtime/sms.ts` | `composition/sms.ts` |
| `servers/runtime/sessions.ts` | `composition/sessions.ts` |
| `servers/runtime/schedule.ts` | `composition/schedule.ts` |
| `servers/runtime/channel-delivery.ts` | `composition/channel-delivery.ts` |
| `servers/runtime/domain-events.ts` `createDomainEventsQueue` | `composition/domain-events-queue.ts` |
| `createPublishers` | `composition/domain-event-publishers.ts` |
| `servers/runtime/webhooks.ts` `createWebhooks` | `composition/webhooks.ts` |
| `createWebhookUrlChecker` | `composition/webhook-url-checker.ts` |
| `servers/http/main.ts` | `composition/http.ts` |
| `servers/worker.ts` | `composition/worker.ts` |
| `servers/utils/shutdown.ts` | `composition/shutdown.ts` |
| `servers/runtime/env.ts` `requiredEnvVar` | `config/required-env-var.ts` |
| `load` | `config/load-package.ts` |
| `servers/http/handler.ts` | `edge/http-handler.ts` |
| `servers/rpc/contract.ts` | `edge/contract.ts` |
| `servers/rpc/app.ts` `callerContext` | `edge/caller-context.ts` |
| `createApiApp` | `edge/api-app.ts` |
| `servers/rpc/errors.ts` `clientErrors` | `edge/client-errors.ts` |
| `toRpcError` | `edge/to-rpc-error.ts` |
| `rpcErrors` | `edge/rpc-errors.ts` |
| `logUnexpected` | `edge/log-unexpected.ts` |
| `servers/rpc/errors.test.ts` | `edge/to-rpc-error.test.ts` (move cases with the function they cover) |
| `app/app.test.ts` | `edge/blog-api.test.ts` |

Delete `servers/scripts/open-session.ts`. The template has no local session script. Sign in with `auth/login`. Delete `servers/api.ts`, `app/`, `domain/`, `infra/`, and `servers/` after the moves. Delete `servers/utils/`.

`domainErrorDefs` stays in `data/errors/domain.ts` next to `DomainError`. The checker allows that const because the class is built from it. Same exception for a schema const the class is built from (`postSchema` plus `PostSchema`, an event schema plus the event class, a use case input const plus the use case class).

## 3. Architecture check

Script: `examples/app-template/scripts/check-architecture.mjs`. It imports `typescript` from the workspace and walks the AST. No grep. No new dependency.

Baseline: `examples/app-template/architecture-baseline.json`.

```json
{ "violations": [] }
```

Each violation id is `rule:path` or `rule:path:detail` when one file has two hits for one rule. `path` is relative to the package, with forward slashes. `detail` is a stable slug of the offending name (the import source, the banned basename, the extra export name). The file is sorted by id before compare.

- A current id missing from the baseline fails as a new violation.
- A baseline id missing from the current set fails as stale.
- The template baseline is empty, so any violation fails.
- The script prints the id and the message. Exit code 1 on failure.

Wire-up:

- `"check:architecture": "node scripts/check-architecture.mjs"`
- `"lint": "biome check . && node scripts/check-architecture.mjs"`

Root `turbo run lint` already runs the package `lint` script, so CI runs the check. The script has a fixture test next to it, `scripts/check-architecture.test.ts`, that parses small source strings (or files under `scripts/fixtures/`) and checks new-vs-stale baseline behavior. Those fixtures are outside `src/`, so the layout check does not see them.

### What it checks

**Layout.** Top-level `src/` entries must be in `data`, `shared`, `features`, `testing`, `adapters`, `composition`, `config`, `edge`. A directory is created only when it has a file.

- `data/` children: `entities`, `schemas`, `value-objects`, `constants`, `events`, `errors`.
- `shared/` children: `ports`, `services`, `policies`, plus files at the `shared/` root.
- `features/<name>/` directories: `api`, `event-handlers`, `scheduled`, `ports`, `services`, `policies`, plus `compose.ts` and other files at the feature root.
- `api/` children: `commands`, `queries` only.
- `adapters/` children are technology directories. Banned there as directory names: `repos`, `events`, `services`, `clients`, `utils`, `helpers`, `common`, `misc`, `lib`.
- `services/` anywhere contains only `.ts` class files. No nested category folders.

**Banned names.** A file or directory basename of `utils`, `helpers`, `common`, `misc`, or `lib`.

**One primary value export.** Count exported classes, functions, enums, and consts. Types and interfaces are free. At most one value, plus consts in the same file that are arguments of that class's factory call (`domainErrorDefs`, `postSchema`, `publishPostInput`). A file that exports only types is legal (`session-jwt.ts`). A second function fails.

**Classes-only `services/`.** The one value export is a class. An exported function fails.

**Import direction.** Resolve relative specifiers and `#` specifiers to a `src/` path. Then:

| From | May import |
| --- | --- |
| `data/` | `data/` |
| `shared/` | `data/`, `shared/` |
| `features/X` | `data/`, `shared/`, `features/X` |
| `testing/` | `data/`, `shared/`, `features/`, `testing/`, and `@hexok/*` port types. Not `adapters/`, `composition/`, `edge/`, `config/` |
| `adapters/` | `data/`, `shared/`, `features/`, `config/`, the same `adapters/<technology>/` |
| `config/` | `config/` only, plus packages |
| `edge/` | `data/`, `shared/`, `features/`, `edge/`, `config/` |
| `composition/` | everything except `testing/` |

A `*.test.ts` file may also import `testing/` and the file it tests. A file that is not a test and not under `testing/` fails on any import that lands in `testing/`.

**Cross-feature.** `features/X` importing `features/Y` fails. Composition injects another feature's use case if that ever happens. It does not happen today.

**Relative vs subpath.** An import that leaves the allowed relative root (the feature, or one top-level tree listed above, or one `adapters/<technology>/`) must use a `#` import. An import that stays inside that root must be relative. `#features/posts/...` from inside `features/posts/` fails.

**One `execute`.** A class in `api/commands/` or `api/queries/` declares `execute` once. The parameter is the schema output, `z.output<typeof schema>` in this template. The AST counts declarations. It does not prove the parameter matches the schema.

## 4. Docs

Template README: replace the layer tree, the factory names, the tokens, the `createApi` paragraph, and the sentence that forbids defaults and transforms. Describe `compose`, `edge/`, and `composition/`. Keep the behavior paragraphs (sessions, webhooks, schedules, env). Update paths and tokens inside them. Webhook tokens stay. Domain event topics become `posts.published`, `posts.unpublished`, `subscribers.joined`.

Skill:

- `SKILL.md` layout bullet becomes the single-package tree. The concept table stays Domain, Application, and Interface adapter as roles. The folder names in that bullet change. The input bullet says `.parseInput()` hands `execute` the schema output, and callers use the input overload.
- `references/application-service.md`: the class lives in `features/<feature>/services/` when one feature uses it, and in `shared/services/` when more than one does. Not `app/services/`. The sample token becomes `posts.save`. The sample factory becomes `AuthenticatedUseCase`.
- `references/port.md`: membership lives in the posts feature services, not `app/`.
- `references/use-case.md`: document `.parseInput()`, guard replacement, and the two signatures. Leave the primitive's plain `UseCase('posts.publish')` sample consistent with the template token.

Concept pages that repeat those sentences: `concepts/application-service.md`, `concepts/use-case/context.md`, `concepts/use-case/index.md` where it shows `post.publish` as the template story. Generic samples that are not the template (`user.find` on the context page) can stay, and gain a `.parseInput()` example.

Do not edit generated files under `packages/docs/src/content/docs/packages/`.

`AGENTS.md` does not name the old folders. Leave it.

## 5. Implementation order

Each step ends green before the next starts. Scoped commands:

```bash
npx turbo run lint type-check test build --filter=hexok
npx turbo run lint type-check test build --filter=@hexok/app-template
```

After the last step, run the same four at the repo root. The template has no Redis integration suite. `@hexok` tests do not need Redis for this change.

1. **Hexok input.** `use-case.ts`, `validate.ts` or `index.ts` for `InferInput`, unit tests, changeset, skill reference, concept page, root README. Template still compiles because the API is additive. Do not rename the template yet.
2. **Layout and names.** Moves, token renames, factory renames, `InternalUseCase.call`, session port split, webhook and subscriber schema splits. Relative imports updated enough to compile. `createApi` may still exist at the end of this step if composition is the next step. Prefer deleting it in step 3 so this step stays a move. If a move forces the call sites to break, keep temporary re-exports out. Fix the imports in place.
3. **Composition.** Add `compose.ts` files, inject `CommitPublishedPost`, split HTTP and worker wiring, delete `createApi`, point tests at `compose`.
4. **Imports.** Add the `imports` map, `customConditions`, Vitest conditions. Convert cross-tree imports to subpaths. Leave intra-feature imports relative.
5. **Architecture check.** Script, fixtures, empty baseline, `lint` script. Fix whatever it reports until the baseline stays empty. That includes the two-signature check, so the overload form is in place before this step is declared done. The signature edit can land in step 2 with the use case moves; this step only confirms it.
6. **Docs.** Template README and any remaining skill or concept lines. Re-run the four commands.

Behavior that must survive: per-class deps, the internal-caller symbol, `ScheduledUseCase.registration()`, the separate webhook catalog, HTTP not reading mail env, and the domain error codes for channel rules.

## Open questions

Recommendations are what the file list above assumes. A "no" changes the list before code.

1. **Domain event tokens use the feature name** (`posts.published`). Webhook tokens stay the external strings, including three segments (`subscriber.post.published`). Should webhook tokens also become `<feature>.<action>` in camelCase? Recommendation: no.
2. **Handler and job tokens** change in this same pass (`posts.emailSubscribers`, `subscribers.remind`). The request named use-case tokens and asked about events. Recommendation: change handlers and jobs too, because rule 1 names them. Cron `name` stays hyphenated.
3. **Port tokens** stay `PostRepository`. Recommendation: leave them. Confirm that rule 1's token sentence is not meant to rename `Port()`.
4. **Class names stay** (`SubscriberReminder` with token `subscribers.remind`, file `subscriber-reminder.ts`). Rule 1 wants token, class, and file to say the same thing (`subscribers.remind`, `RemindSubscribers`, `remind-subscribers.ts`). Recommendation: do not rename classes in this pass.
5. **`compose` overload skips delivery on HTTP** so HTTP does not construct mail. The alternative is a delivery port that HTTP must pass, including an unavailable sender. Recommendation: the overload.
6. **Tests may construct entities, adapters, and fakes.** They may not construct use cases, handlers, jobs, or services. Rule 9 says tests never construct classes by hand. Recommendation: treat that sentence as the use-case graph. `new Post` in `post.test.ts` stays.
7. **`blog-api.test.ts` stays one suite.** Recommendation: do not split it onto each use case file in this change.
8. **Extra `#` imports** beyond `#data`, `#shared`, and `#features`. Recommendation: add `#adapters`, `#composition`, `#config`, `#edge`, and `#testing` so the relative-import rule is checkable on the infra side.
9. **No package barrel.** Rule 8's main export is the subpath map. Recommendation: no `src/index.ts`.
10. **One `execute` declaration is the architecture-check rule.** The parameter is the schema output. The checker counts declarations and does not prove they match the schema. Recommendation: one signature, `z.output<typeof schema>` in the template.
