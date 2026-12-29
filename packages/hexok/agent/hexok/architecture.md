# Architecture

This file decides where code goes and what it is called in a project built on hexok. Read it before you add, move, rename, or review backend code. The other references say how each primitive is written.

A project that follows it reads the same as every other one. Data is entities and schemas. Business logic is use cases. Work that follows from a fact is an event and its handlers. Do not bring in another pattern, such as controllers with logic, manager classes, or a repository that decides business rules.

These rules do not cover client UI. A project that needs an exception writes it down with the reason: in `hexok-check.json` when the check covers the rule, otherwise in its `AGENTS.md`. In a project that does not follow the layout yet, put new code where this file says and leave unrelated files where they are.

## Decide what it is

Take the first row that matches.

| The code | It is a | It lives in |
| --- | --- | --- |
| Is the shape or the rules of one stored thing | Schema, entity | `data/schemas/`, `data/entities/` |
| Is a small value with rules and no identity | Value object | `data/value-objects/` |
| Is a fixed set of values, such as roles or plan tiers | Constant | `data/constants/` |
| Says that something happened | Event | `data/events/`, and the event catalog |
| Is a named refusal | Error catalog member | `data/errors/` |
| Is one action a caller triggers | Use case | `features/<feature>/api/commands/` or `api/queries/` |
| Is one action that only other use cases, handlers, or jobs trigger | Internal use case | `features/<feature>/api/internal/` |
| Reacts to one event | Event handler | `features/<feature>/event-handlers/` |
| Runs on a schedule | Scheduled use case | `features/<feature>/scheduled/` |
| Names I/O that a use case, handler, or service needs | Port | `ports/` |
| Is shared logic that needs a port | Application service | `services/` |
| Is a business rule across several entities, with no I/O | Policy, a pure function | `policies/` |
| Does the I/O a port names | Adapter, and its mapper | `adapters/<technology>/` |
| Converts between the wire and a use case | Gateway | `edge/` |
| Constructs and connects objects | Composition | `features/<feature>/compose.ts`, `composition/` |
| Reads the environment | Config | `config/` |

`ports/`, `services/`, and `policies/` sit in the feature when one feature uses the file, and in `shared/` when more than one does.

Some cases are easy to get wrong:

- A rule about one entity is a method on that entity, not a policy.
- Logic that needs a port and has one user is a private method on that use case. With several users it is a service. It is never a free function that takes a port as an argument.
- `services/` holds classes only.
- A pure function that is not a business rule is its own file, named for what it does, at the root of the feature or of `shared/`.
- Entities, schemas, value objects, constants, events, and errors go in `data/` even when one feature uses them. A use case's own input schema stays in the use case's file.

## Layout

The directory names are exact. Do not add another top-level directory to `src/`. Create a directory when it has a file.

One package, for a service, an example, or a small application. `examples/app-template` has this layout:

```
src/
  domain/
    data/                  entities/ schemas/ value-objects/ constants/ events/ errors/
  app/
    shared/                use case families; ports/ services/ policies/
    features/<feature>/
      api/commands/        use cases that change state
      api/queries/         use cases that read state
      api/internal/        use cases that only other code in the application calls
      event-handlers/
      scheduled/
      ports/
      services/
      policies/
      compose.ts
  infra/
    adapters/<technology>/ clients, adapters, mappers
    testing/               in-memory fakes
  servers/
    composition/           composition root, HTTP and worker entries, shutdown
    config/                parses the environment into typed values
    edge/                  contract, procedures or routes, error mapping
    admin/                 only when the project has admin tasks
```

Two packages, when several applications share the domain or the project keeps drivers out of the domain's dependencies. The directories are the same. Each package's `src/` is flat, because the package is the layer:

```
packages/<domain>/src/     data/ shared/ features/ testing/
packages/<infra>/src/      adapters/ composition/ config/ edge/ admin/
```

In the two-package layout each application owns its contract, procedures, and process entries. `edge/` holds only what more than one application shares.

A feature is one capability of the product, named for it, such as `posts` or `invites`. A capability that mostly reacts to others, such as `notifications` or `search`, is a feature too.

## Dependencies

Dependencies point inward: servers, then infra, then app, then domain.

- `domain/` imports `hexok`, the schema library, and pure libraries.
- `app/` also imports the `@hexok/*` packages named for a capability, such as `@hexok/email` or `@hexok/logger`. It uses their ports and types. It does not construct their adapters.
- Only `infra/` and `servers/` import a driver, a vendor SDK, or a `@hexok/*` package named for a technology, such as `@hexok/queue-redis`.
- Only a process entry or a file in `config/` reads `process.env`. `config/` parses it, and everything else receives typed values.
- Import across directories with `#data/*`, `#shared/*`, `#features/*`, and the same alias for each other directory. Relative imports stay inside one feature. The aliases are the same in both layouts.
- Production code does not import `testing/`.

A feature does not import another feature's files, with one exception. It may `import type` another feature's internal use case, take it on `deps`, and call it. The composition root passes the instance in. Imports between features do not form a cycle.

Two features that only need to know something happened do not call each other. One publishes an event and the other handles it.

## Names

- The token, the class, and the file say the same thing: `posts.publish`, `PublishPost`, `publish-post.ts`.
- Tokens are `<feature>.<action>`, each part camelCase. An event's action is past tense: `posts.published`.
- Files and directories are kebab-case.
- A handler's token is also its queue consumer group. Renaming one starts a new group, so treat it as a deploy change.
- One file has one exported class or function, plus the types and schemas it owns.
- Do not name a file or directory `utils`, `helpers`, `common`, `misc`, or `lib`. Name it for what it does.
- Code lives at the narrowest scope that uses it. Move it to `shared/` when a second feature needs it, not before.

## Who may call

The base class says who may call a use case. Keep these families in `shared/`:

| Family | Caller |
| --- | --- |
| `PublicUseCase` | Anyone |
| `AuthenticatedUseCase` | A signed-in caller. Its guard refuses a call without one |
| `InternalUseCase` | Another use case, a handler, or a scheduled use case |
| `ScheduledUseCase` | The schedule coordinator. It extends `InternalUseCase` |

Signing in is not permission. A use case that reads or changes something owned by a user or an organization also checks that this caller may do it.

An internal use case lives in `api/internal/`, whether it changes state or reads it. It extends `InternalUseCase`, and only such a class goes in that directory. No gateway exposes it.

## Dependencies of one class

Each use case, handler, and service declares its own `deps` type with only what it calls. Do not share one `deps` type between classes. Do not pass an application or container object that a class picks from.

## Composition

`features/<feature>/compose.ts` receives ports and shared services. It constructs the feature's services, use cases, handlers, and scheduled use cases. It does not construct an adapter.

The composition root constructs adapters and shared services and calls each `compose`. It holds no business logic. Tests call the same `compose` with the in-memory fakes from `testing/`.

## Gateway

A procedure or route builds the context, calls one use case, and converts the result or the error. It holds no business logic. A use case returns domain values. It does not return a wire shape or a status code.

## Follow a feature

These rules make a feature searchable. Start from any token.

1. Search the use case token, such as `posts.publish`, to find its class. `execute` is the whole story.
2. Its `deps` list everything it can touch.
3. `new PostPublished` marks where the event leaves. Search `PostPublished` to find every handler.
4. `compose.ts` shows which objects the feature uses.
5. The error code in a response is a member of the error catalog. Search it to find where it is thrown.

## Check your work

Before you finish:

- Every new file is in a directory from the layout, and its name matches its class and token.
- No file in `domain/` or `app/` imports a driver, a technology adapter, or `infra/`.
- No feature imports another feature, except the type of an internal use case.
- No free function takes a port.
- Each state change a caller triggers is in a command. Each command checks that the caller may do it.
- Each handler can run twice for the same event without doing the work twice.
- Tests sit beside the file they test.
- `npx hexok check` passes, and so does the project's own architecture check when it has one. Fix the code. Do not add a baseline entry or an exception unless the person you work for agrees to it.

## The check

`npx hexok check` reads the project's TypeScript files and reports each place that breaks a rule in this file. Run it from the repository root. It finds every package with one of the two layouts, up to three directories down. Put it in the `lint` script, so CI runs it. It uses the project's own `typescript`. A project on `typescript` 7 also installs `@typescript/typescript6`, because version 7 has no API the check can use. A plain run changes no file.

| Rule | It reports |
| --- | --- |
| `layout`\*, `missing-compose`\* | A directory that is not in the layout, and a feature without `compose.ts` |
| `name`\* | A vague name, or one that is not kebab-case |
| `one-export`\*, `service-class`\* | A second exported class or function in a file, and a function in `services/` |
| `placement`\* | An entity, event, port, adapter, handler, or use case in the wrong directory |
| `token`\* | A use case or handler token that is not `<feature>.<action>` in camelCase |
| `execute-method` | `execute` as a class field, which skips the guard and hooks |
| `import-direction`, `testing-import` | An import that points outward, or production code that imports `testing/` |
| `feature-import`, `feature-cycle` | An import from another feature, except the type of an internal use case, and a cycle |
| `relative-import`\* | A relative import that leaves its feature or directory |
| `library` | A driver, a vendor SDK, or a technology adapter imported by the domain or the application |
| `env` | `process.env` outside a process entry and `config/` |
| `function-port`\* | A free function that takes a port |

It does not know every I/O library, and it cannot see whether a class name fits, a rule sits on the right entity, or a command checks its caller. Read the list above for those.

The check needs no settings. A project that wants some adds `hexok-check.json` at the root:

```json
{
  "warn": ["name"],
  "exceptions": [
    {
      "rule": "layout",
      "files": ["packages/domain/src/features/*-channel/**"],
      "reason": "Each channel has setup, inbound, and outbound parts"
    }
  ]
}
```

- `warn` lists rules that print and do not fail. Only a rule marked \* above may be there. The others guard a boundary and always fail.
- An exception accepts one rule in some files, and needs a reason. It works for every rule. `*` matches inside one directory and `**` matches any depth. An exception that matches nothing fails, so remove it.

A project with old violations records them once with `npx hexok check --baseline`. That writes `hexok-check-baseline.json`. Commit it. After that a new violation fails, and so does an entry that no longer happens. Run the same command to remove fixed entries. It never adds one to an existing file. A handler's token is its consumer group, so leave an old one in the baseline until you plan that change.
