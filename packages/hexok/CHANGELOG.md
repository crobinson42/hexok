# hexok

## 2.6.3

### Patch Changes

- [#113](https://github.com/amsof/hexok/pull/113) [`3168e3e`](https://github.com/amsof/hexok/commit/3168e3e9f2d7e9d95f4b8df9cd29ee480b99843e) Thanks [@crobinson42](https://github.com/crobinson42)! - The catalog in the agent docs lists `@hexok/oauth-server` and its adapters, and `hexok check` knows it as a capability package.

## 2.6.2

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 2.6.1

### Patch Changes

- [#109](https://github.com/crobinson42/hexok/pull/109) [`509adbb`](https://github.com/crobinson42/hexok/commit/509adbba7d012147594daef95242c6e357d48a01) Thanks [@crobinson42](https://github.com/crobinson42)! - The agent docs list `@hexok/preflight` and `@hexok/maintenance`, and `hexok check` treats both as capability packages.

## 2.6.0

### Minor Changes

- [#107](https://github.com/crobinson42/hexok/pull/107) [`64b2e51`](https://github.com/crobinson42/hexok/commit/64b2e5145c9115cb6e2a6c1e738cfc990d41d634) Thanks [@crobinson42](https://github.com/crobinson42)! - `npx hexok check` checks a project against the architecture reference: layout, names, tokens, import direction, imports between features, and where I/O and `process.env` may appear. It works for the one-package and the two-package layout and uses the project's own `typescript`, or `@typescript/typescript6` beside version 7. `--baseline` records the violations a project already has, so only new ones fail. An optional `hexok-check.json` makes naming and folder rules warnings, and accepts a rule break in chosen files with a reason.

### Patch Changes

- [#107](https://github.com/crobinson42/hexok/pull/107) [`803742f`](https://github.com/crobinson42/hexok/commit/803742fe220a58102d78c91e335d29506aebd0c6) Thanks [@crobinson42](https://github.com/crobinson42)! - The agent docs have an architecture reference, `agent/hexok/architecture.md`. It decides where code goes, what it is called, and what it may import, for a one-package and a two-package project. The entry file starts with a short version of its placement table.
  
  The other references now agree with it. Event tokens are `<feature>.<past tense>`, an event payload carries ids instead of the whole entity, a repository `get` returns `null` for a missing row, and a handler expects the same event twice. An application service is described as logic that needs a port.
  
  The line `npx hexok` adds now covers adding, moving, and reviewing backend code. A project that already has the line keeps it.

- [#107](https://github.com/crobinson42/hexok/pull/107) [`99b8a9a`](https://github.com/crobinson42/hexok/commit/99b8a9aa6d7acfe97682e2b2ab0578db5591a665) Thanks [@crobinson42](https://github.com/crobinson42)! - A use case from a `UseCase.context` family with a guard or hooks throws when it is constructed and `execute` is a class field. Before, the field replaced the wrapped method, so the guard and the hooks never ran. Declare `execute` as a method.

## 2.5.5

### Patch Changes

- [#103](https://github.com/crobinson42/hexok/pull/103) [`7ea53dc`](https://github.com/crobinson42/hexok/commit/7ea53dc70a3465bb2211f5d8f0c1f79c887b956d) Thanks [@crobinson42](https://github.com/crobinson42)! - The package catalog in the agent docs lists one-time codes under `@hexok/auth`.

## 2.5.4

### Patch Changes

- [#98](https://github.com/crobinson42/hexok/pull/98) [`32a81a1`](https://github.com/crobinson42/hexok/commit/32a81a1c96bb2f1b90840f68f0310d3abb254c07) Thanks [@crobinson42](https://github.com/crobinson42)! - The package catalog in the agent docs names `@hexok/rate-limit` and `@hexok/rate-limit-redis`, and the skill's triggers include `rate-limit`.

## 2.5.3

### Patch Changes

- [#96](https://github.com/crobinson42/hexok/pull/96) [`394c497`](https://github.com/crobinson42/hexok/commit/394c497bf458b5fe7a27fe1c70934b66d9c30965) Thanks [@crobinson42](https://github.com/crobinson42)! - The logger row in the package catalog describes `RedactingLogger` and `SentryLogsLogger`, and the queue row names `MemoryQueue`.

## 2.5.2

### Patch Changes

- [#88](https://github.com/crobinson42/hexok/pull/88) [`e568d54`](https://github.com/crobinson42/hexok/commit/e568d54f0b4281bac1ffa16c026d6fa1007e23ba) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `prepareIntegrationEvent` and `createIntegrationDispatcher` for ordered delivery. Publish all versions in one entry and route each event type to one handler or an explicit ignore. Document the helpers in the agent reference.

- [#88](https://github.com/crobinson42/hexok/pull/88) [`e568d54`](https://github.com/crobinson42/hexok/commit/e568d54f0b4281bac1ffa16c026d6fa1007e23ba) Thanks [@crobinson42](https://github.com/crobinson42)! - Add the ordered queue port and its Redis adapter to the catalog. Install `@hexok/ordered-queue` and `@hexok/ordered-queue-redis` together. A retry holds its place for that key and consumer group until the message succeeds or an operator resolves the block.

## 2.5.1

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 2.5.0

### Minor Changes

- [#69](https://github.com/crobinson42/hexok/pull/69) [`c55853b`](https://github.com/crobinson42/hexok/commit/c55853b7b8b0fadfa88fd679a96236bdee7a4d34) Thanks [@crobinson42](https://github.com/crobinson42)! - The agent docs ship as plain markdown at `node_modules/hexok/agent/hexok.md`. The entry file lists every `@hexok/*` package, including ones a project has not installed, and links the concept references (`agent/hexok/*.md`), the build steps, and the conventions. `npx hexok` adds a one-line pointer to the project's `AGENTS.md` or `CLAUDE.md`. It is safe to run twice, and `--dry-run` previews the change. The `hexok` skill is now a short stub that points at the entry file, and the references moved from `skills/hexok/references/` to `agent/hexok/`.
  
  To migrate: run `npx hexok` (use `--file CLAUDE.md` when both files exist, because Claude Code reads only `CLAUDE.md`), delete the old synced `hexok` skill folder by hand from each agent skill directory, and remove `npx skills update` from scripts, CI, and docs.

## 2.4.0

### Minor Changes

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - A `UseCase.context` guard may return `{ input }` so later guards, hooks, and `execute` see that value. `.parseInput()` validates `spec.input` and passes the schema output to `execute`. `InferInput` is the schema's input type.

### Patch Changes

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill says `src/config/` parses the environment into typed values and composition receives those values.

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill describes the app template layout: `data/`, `shared/`, `features/<feature>/`, and `compose.ts`. Use-case samples use `posts.publish`. Application services live in `features/<feature>/services/` or `shared/services/`.

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill no longer lists `src/admin/` in the app template layout.

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - A parsing use case annotates `execute` once with the schema output. For Zod, that is `z.output<typeof schema>`.

- [#67](https://github.com/crobinson42/hexok/pull/67) [`28376e9`](https://github.com/crobinson42/hexok/commit/28376e94fbf43b62a22601eb7cbf51ce25ed969b) Thanks [@crobinson42](https://github.com/crobinson42)! - The `UseCase` base constructor is public. A use case with no ports can omit its constructor and still be built with `new`.

## 2.3.1

### Patch Changes

- [#65](https://github.com/crobinson42/hexok/pull/65) [`1ca1dcc`](https://github.com/crobinson42/hexok/commit/1ca1dcce8e8ea4ec78027081a55647e58ba878a6) Thanks [@crobinson42](https://github.com/crobinson42)! - `instanceof` narrows a union of events again. In 2.3.0 `EventObject` was an interface, and TypeScript kept every event in the union after an `instanceof` check. It is now a type alias. Declarations still print `EventObject<Token, S>`.

## 2.3.0

### Minor Changes

- [#63](https://github.com/crobinson42/hexok/pull/63) [`c70b908`](https://github.com/crobinson42/hexok/commit/c70b9089576a799c6271c97bb0838c5a096ad02a) Thanks [@crobinson42](https://github.com/crobinson42)! - `Event` returns the named type `EventClass<Token, S>`, its instances are `EventObject<Token, S>`, and `EventCatalog` returns `EventCatalogClass<Token, Events>`. All three are exported. A `.d.ts` file that exports an event or a catalog prints these names instead of each class body. An inferred catalog's declaration gets much smaller, and the TS7056 limit is harder to reach. Existing code compiles unchanged.

## 2.2.12

### Patch Changes

- [#61](https://github.com/crobinson42/hexok/pull/61) [`a523c5e`](https://github.com/crobinson42/hexok/commit/a523c5e8cf83691f4ab697d38f100d93d6aa403e) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill says that a port or adapter catalog can hold both refusals and faults, and that the gateway or the worker decides for each code.

## 2.2.11

### Patch Changes

- [#52](https://github.com/crobinson42/hexok/pull/52) [`f320d2a`](https://github.com/crobinson42/hexok/commit/f320d2aadd1c4f44ca7067d26d293cf2b5f3c753) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill says that `instanceof CodedError` matches only errors from the same copy of `hexok`. The `Port` comment and the skill say that TypeScript does not tell apart two ports with the same members.

## 2.2.10

### Patch Changes

- [#50](https://github.com/crobinson42/hexok/pull/50) [`9b60d6c`](https://github.com/crobinson42/hexok/commit/9b60d6c7c33210bbda0c01da7efc15efa4f60ce1) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill says that `Errors(...).is` and `instanceof` match only errors from the same installed copy of the catalog class.

## 2.2.9

### Patch Changes

- [#37](https://github.com/crobinson42/hexok/pull/37) [`6781e48`](https://github.com/crobinson42/hexok/commit/6781e488d102d3a9b857ee7b79319145b19e314c) Thanks [@crobinson42](https://github.com/crobinson42)! - The `hexok` README says the npm package ships the agent skill at `node_modules/hexok/skills/hexok`. The `@hexok/ioredis-lifecycle` README says an application's own Redis adapter may import it.

## 2.2.8

### Patch Changes

- [#35](https://github.com/crobinson42/hexok/pull/35) [`8d72f35`](https://github.com/crobinson42/hexok/commit/8d72f3584561f002966cbc2183aa488e9aab03fe) Thanks [@crobinson42](https://github.com/crobinson42)! - `UseCase.context` factories type-check their statics without intersecting them with the spec again. A spec with a wide property type, such as a Zod schema, no longer costs thousands of type instantiations for each call.

## 2.2.7

### Patch Changes

- [#31](https://github.com/crobinson42/hexok/pull/31) [`9ef8652`](https://github.com/crobinson42/hexok/commit/9ef8652b9273debd02bfa8a218e39d2d3765ca77) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill documents application services: shared app-layer policy that is not a port.

## 2.2.6

### Patch Changes

- [#27](https://github.com/crobinson42/hexok/pull/27) [`f7d659f`](https://github.com/crobinson42/hexok/commit/f7d659f76589371c827b972cb98c30cedac40653) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill's gateway step says how a route proves the caller and points to `@hexok/auth`.

## 2.2.5

### Patch Changes

- [#21](https://github.com/crobinson42/hexok/pull/21) [`b671d05`](https://github.com/crobinson42/hexok/commit/b671d05d2da64ef685a7aaf91b8a579dcda60073) Thanks [@crobinson42](https://github.com/crobinson42)! - The integration events skill reference says contract schemas describe JSON, and covers retiring a version.

## 2.2.4

### Patch Changes

- [#19](https://github.com/crobinson42/hexok/pull/19) [`c456d74`](https://github.com/crobinson42/hexok/commit/c456d741b5fde1d356646c4eb043d766cee6b03e) Thanks [@crobinson42](https://github.com/crobinson42)! - The agent skill covers integration events from `@hexok/integration-events`, for facts another application that deploys on its own consumes.

## 2.2.3

### Patch Changes

- [`62b1458`](https://github.com/crobinson42/hexok/commit/62b14589999112343e999cfddc5613bcee8f4d5c) Thanks [@crobinson42](https://github.com/crobinson42)! - The event catalog reference matches the app template's queue wire format.

## 2.2.2

### Patch Changes

- [`091523f`](https://github.com/crobinson42/hexok/commit/091523f4119b6ebff19cd1d72ee61cd26c0ed985) Thanks [@crobinson42](https://github.com/crobinson42)! - `subscribe` requires `maxDeliveries`. A positive integer runs the handler at most that many times. `'unlimited'` keeps retrying. A retry at the ceiling is acknowledged. The Redis adapter reads the pending delivery count and parks a give-up when a sink is set. A give-up is `source: 'queue'`, `operation: 'deliver'`, subject `topic:id`, and error `queue: deliveries exhausted`. Quarantine has no replay method. A republish is a new entry.

## 2.2.1

### Patch Changes

- [#9](https://github.com/crobinson42/hexok/pull/9) [`45b26c8`](https://github.com/crobinson42/hexok/commit/45b26c83eb06e4b1320f294e6f8fc430d432c992) Thanks [@crobinson42](https://github.com/crobinson42)! - The event catalog skill reference describes the app template with one catalog, `DomainEvents`. The template no longer has client events.

- [#9](https://github.com/crobinson42/hexok/pull/9) [`ef5febe`](https://github.com/crobinson42/hexok/commit/ef5febef9cdb084c346ac4f34953f72cd030592d) Thanks [@crobinson42](https://github.com/crobinson42)! - The skill's adapter reference covers the Redis adapters' shared lifecycle: await `start()` and `subscribe()`, stop in reverse order, and match on the lifecycle error `code`. It explains `state`, each error code and when to retry, `startTimeoutMs`, and how every adapter's `stopTimeoutMs` must fit in the Kubernetes grace period.

## 2.2.0

### Minor Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`faf7f47`](https://github.com/crobinson42/hexok/commit/faf7f472b56ad6e2b1b17dac86908e20ee6540a6) Thanks [@crobinson42](https://github.com/crobinson42)! - `EventHandler` instances carry `token` and `event`, the same values as the statics.

### Patch Changes

- [#5](https://github.com/crobinson42/hexok/pull/5) [`11e10cd`](https://github.com/crobinson42/hexok/commit/11e10cd90b636215324f3f54c03acdd91a3da159) Thanks [@crobinson42](https://github.com/crobinson42)! - `DeepReadonly` leaves branded primitives alone, so `z.string().brand()` stays that brand on `props`, `original`, and `toProps()`.

## 2.1.1

### Patch Changes

- [`dea889b`](https://github.com/crobinson42/hexok/commit/dea889b2b211fbc6bc5ff2a8972041655833ea76) Thanks [@crobinson42](https://github.com/crobinson42)! - Document a `deps` object for use-case and handler constructors in the agent skill. Optional instance settings stay on a second `config` argument.

## 2.1.0

### Minor Changes

- [`04a25b2`](https://github.com/crobinson42/hexok/commit/04a25b2f29fd477bdd80ea907a47ca291ad3e1e9) Thanks [@crobinson42](https://github.com/crobinson42)! - Ship an agent skill at `skills/hexok`. Install it with `npx skills add crobinson42/hexok`. `npx skills update` refreshes it from the GitHub repository. The entry skill walks a feature from the user story through entities, use cases, events, adapters, the gateway, and where handlers run, and points at a reference for each primitive.

## 2.0.0

### Major Changes

- [`ee89169`](https://github.com/crobinson42/hexok/commit/ee891693e7d571391402481871691d05cac5012a) Thanks [@crobinson42](https://github.com/crobinson42)! - `UseCase` and `Entity` no longer take an error map or expose `error()`. Application refusals are thrown from an `Errors` catalog and caught by the application. `defineErrors`, `EmptyErrors`, and `ErrorArgs` are removed. Schema checks still throw `CodedError` with code `VALIDATION`.

- [`50fd2dc`](https://github.com/crobinson42/hexok/commit/50fd2dcb3a633ad1238745271884ae07adccb557) Thanks [@crobinson42](https://github.com/crobinson42)! - Hexok is now the primitives only: `Schema`, `Entity`, `UseCase`, `Port`, `Adapter`, `Event`, `EventCatalog`, and `Errors`, imported from `hexok`.

  `Errors` is an application error catalog. `throw DomainError.UserExists({ id })` from a use case, an entity, or an adapter. A gateway imports that catalog and maps each member.

  The token and any schema are arguments of the primitive (`class User extends Entity('User', userSchema)`), so a subclass does not declare `static readonly` fields and does not write `as const`. Required behavior is an abstract method. Omitting `execute`, or a port method on an adapter, is a compiler error on that class. `start`, `stop`, `parse`, and `set` can be overridden.

  `hexok/core`, `hexok/domain`, `hexok/app`, `hexok/infra`, `hexok/runtime`, and `hexok/testing` are gone, along with `App.from`, HTTP, RPC, guards, interceptors, and channels. A use case takes its ports in the constructor. The application constructs it.

### Minor Changes

- [`50a3c2a`](https://github.com/crobinson42/hexok/commit/50a3c2ae7258c22a958432f81b4e593138eba555) Thanks [@crobinson42](https://github.com/crobinson42)! - `Errors` member factories take an optional message as the first argument. The catalog message stays the default. A member with `data` takes that payload after the message.

- [`bdeb2ee`](https://github.com/crobinson42/hexok/commit/bdeb2ee0ef8dbc16e5033eb82b3eae58e7a200b4) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `EventInstance<typeof Catalog>` for the event objects in a catalog. Each instance carries its token. `Catalog.message` and `Catalog.parse` convert between an instance and `EventMessage`. `EventHandler` binds a handler class to one event.

- [`6baf9b2`](https://github.com/crobinson42/hexok/commit/6baf9b255904aaa32b2590602578b9d371231f35) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `EventMessage<typeof Catalog>`, the `{ key, payload }` union for an event catalog. Pass a catalog key as the second type argument to keep one entry.

- [`87dd117`](https://github.com/crobinson42/hexok/commit/87dd117fc6287581417fb55840dfd60275576101) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `Mapper`, which translates an entity or a schema to the shape an adapter stores, and back. Schema checks are off unless `{ validate: true }` is set on the mapper or the call. `MapperClass` is exported so an exported subclass can keep `fromSource` and `toSource` protected.

- [`b33efaf`](https://github.com/crobinson42/hexok/commit/b33efaf7f03440cc3898f9218dd4c7f92f53ff8d) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `UseCase.context<Ctx, Spec>()`, a family factory for a per-call context, optional guards, optional hooks, and required statics. The optional argument is a settings object with no keys yet. Pass nothing. `{}` is allowed. `guard` and `hooks` are methods, not fields of that object. A missing `<Ctx>` type argument is a type error. `Spec` defaults to no required statics. `.guard(fn)` and `.hooks(def)` each return the same factory a class extends. Order does not matter. Either may be omitted. Another `.guard()` runs after guards already registered. A second `.hooks()` throws `hexok: UseCase hooks are already set` when the factory is created, if the first registration had at least one callback. An empty `.hooks({})` does not register hooks and does not wrap `execute`. The call is `{ ctx, spec, token, input }`. `input` is the argument passed to `execute`. The method receives that same value. Hexok does not validate it. `.hooks` infers the value returned from `preExecute` as the `state` argument of `postExecute`, `onCatch`, and `onFinally`. If `preExecute` is omitted, that state is `void`. `postExecute` also receives `result`. `onFinally` receives `status: 'success'` with `result`, or `status: 'failure'` with `error`. The pipeline is guard (outside try), `preExecute`, the method, `postExecute`, `onCatch` then rethrow, `onFinally`. A guard throw does not enter the hooks. A throw inside `onCatch` replaces the error after `onFinally` sees the original one. Statics are copied onto the class. `SchemaSource` is exported.

- [`be9456d`](https://github.com/crobinson42/hexok/commit/be9456db31b3396f38e455bd816299dc77ab02af) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `UseCase.Ctx<typeof Factory>`, the context type of a `UseCase.context` factory. It is `ctx` on `UseCase.GuardParameters<typeof Factory>`. Pass the factory. A subclass, and a plain `UseCase(token)` class, are `never`.

- [`78cb3f7`](https://github.com/crobinson42/hexok/commit/78cb3f72abfa0967369c043245e76224cf105b21) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `UseCase.GuardParameters<typeof Factory>`, the call `{ ctx, spec, token, input }` passed to a `UseCase.context` guard and to `preExecute`. `input` is the argument passed to `execute`. Hexok does not validate it. `UseCase.context<Ctx, Spec>()` returns a factory. The optional argument is a settings object with no keys yet. `.guard(fn)` and `.hooks(def)` each return that factory. `.hooks` infers the value returned from `preExecute` as the `state` argument of `postExecute`, `onCatch`, and `onFinally`. If `preExecute` is omitted, that state is `void`. `postExecute` also receives `result`. `onFinally` receives `status: 'success'` with `result`, or `status: 'failure'` with `error`. `UseCase.context` returns `UseCase.ContextFactory`, so an exported factory const infers its type under declaration emit.

### Patch Changes

- [`2e15b21`](https://github.com/crobinson42/hexok/commit/2e15b21fa7314ee9f496c80ac8e99794003cdfc7) Thanks [@crobinson42](https://github.com/crobinson42)! - Add a package README, homepage, and npm keywords pointing at the docs site (https://crobinson42.github.io/hexok/).

- [`e9fafc5`](https://github.com/crobinson42/hexok/commit/e9fafc5e361642e87d1037807553438f5a482f04) Thanks [@crobinson42](https://github.com/crobinson42)! - Document `@hexok/typebox` for `typebox` 1 schematics. `typebox(schema)` infers `Static`. `typeboxDecode(schema)` infers `StaticDecode` and decodes.

## 1.0.0

### Major Changes

- [`246ba9e`](https://github.com/crobinson42/hexok/commit/246ba9e584d6bade2a2c5f4585fe1277a9596cd2) Thanks [@crobinson42](https://github.com/crobinson42)! - Rename the library from Kerf to Hexok (Hexo Kit). Install with `npm i hexok` and import layers as `hexok/core`, `hexok/domain`, `hexok/app`, `hexok/infra`, `hexok/runtime`, and `hexok/testing`. Completeness and runtime diagnostics use the `hexok:` prefix.

### Minor Changes

- [`96f744c`](https://github.com/crobinson42/hexok/commit/96f744cf8bc4fa949adaeedffbb50e39bf95299f) Thanks [@crobinson42](https://github.com/crobinson42)! - Unify Hexok identities on `key` (events, entities, use cases, port tokens, catalogs, interceptors, envelopes). `Port.token<I>()(key)` infers a literal key. Event catalogs accumulate registered classes so `publish()` is typed from `static publishes`.

- [`ce061d1`](https://github.com/crobinson42/hexok/commit/ce061d1c4d22d816da1ec3e48f6948ead3c3f427) Thanks [@crobinson42](https://github.com/crobinson42)! - Entities throw instead of returning `Result`. `create` / `restore` / `parse` throw `CodedError` `VALIDATION`. Declared refusals use `this.error(code)` / `Incident.error(code)` (undeclared codes are a type error on the static call and a programming error at runtime). Use cases no longer unwrap entity methods.

- [`dfc6ffb`](https://github.com/crobinson42/hexok/commit/dfc6ffbebfceea9b744c08088ec66312f1d464f1) Thanks [@crobinson42](https://github.com/crobinson42)! - Catalog kind `broker` is now `queue` (`QueueAdapter`, `InMemoryQueue`). `EventChannel` + `.route(channel, adapter)` owns join, claim refresh, and fan-out to live sessions on a bus catalog. Presence is a `ChannelAdapter`; distribution stays `.bind(catalog, bus)`.

- [`795080a`](https://github.com/crobinson42/hexok/commit/795080a504565970ddced5e173300f4e38ec7828) Thanks [@crobinson42](https://github.com/crobinson42)! - Replace `ApiUseCase` with sibling `ExternalUseCase` (`trigger: 'external'`) and `InternalUseCase` (`trigger: 'internal'`). Delete `static internal` and per-use-case `static middleware`. `deriveContract` returns `{ entries }` instead of `{ routes }`. HTTP RPC stays in `hexok/runtime`.

- [`45649f2`](https://github.com/crobinson42/hexok/commit/45649f25ef52d121195c1a351e82f3cde93b18d6) Thanks [@crobinson42](https://github.com/crobinson42)! - Error maps and `CodedError` no longer carry HTTP status. Use-case `deriveContract` is transport-neutral (`key`, `input`, `output`, `errors`). Runtime HTTP maps codes to status and derives `POST /rpc/...` paths.

- [`45649f2`](https://github.com/crobinson42/hexok/commit/45649f25ef52d121195c1a351e82f3cde93b18d6) Thanks [@crobinson42](https://github.com/crobinson42)! - Entity, TrackedEntity, ApiUseCase, and EventUseCase constructors are protected. AppBuilder and TestAppBuilder constructors are private — use `App.from` / `App.test`.
