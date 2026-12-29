# Hexok conventions

Apply these when you write or review hexok code.

- A use case, an event handler, and an adapter that takes a driver receive collaborators as one `readonly` object named `deps`, including a class with a single collaborator. Keys are the collaborator names. Write the core port first in the type. Call sites may pass keys in any order. The body uses `this.deps`. Optional instance settings are a second argument, `config?`, also `readonly`. Omit `config` when there are none. New ports and application services go on `deps`. New flags go on `config`. Do not add a third positional argument. A per-request choice stays on `execute`'s input. A value declared for a whole `UseCase.context` family stays on that factory's static spec. Entity payloads, event payloads, error-catalog factories, and port methods stay data arguments.
- Tokens are factory arguments: `Entity('Post', PostSchema)`, `UseCase('posts.publish')`, `Port('PostRepository')`, `Event('posts.published', postPublishedSchema)`, `EventCatalog('blog', { postPublished })`, `EventHandler('posts.emailSubscribers', PostPublished)`, `Errors('blog', { ... })`. A subclass does not redeclare the token. Use-case and handler tokens are `<feature>.<action>`. Domain event tokens are past tense and start with the feature name. The catalog map key stays `postPublished`.
- `execute`, `handle`, port methods, and a mapper's `fromSource` and `toSource` are methods on the class. The compiler reports a missing one. `start`, `stop`, `parse`, and `set` already exist and may be overridden.
- A use case throws a catalog member when the story refuses. Schema checks throw `CodedError` with code `VALIDATION`. Catch both at the gateway or the worker.
- Call catalog factories without `new`: `BlogError.BlankTitle()`.
- A context family parses input when the factory calls `.parseInput()`, or when a guard returns `{ input }`. `.parseInput()` validates the static `input` schema and passes the schema output to later guards, hooks, and `execute`. Annotate `execute` once with that output. For Zod, use `z.output<typeof schema>`. `Infer` is the same output for any Standard Schema. Families that do not opt in pass the caller argument through. Plain `UseCase(token)` does not parse.
- Annotate `execute` on the subclass. Callers see that annotation. On a context family, the parameters are `(ctx, input)` and `ctx` is `UseCase.Ctx<typeof Factory>`.
- Publish `new PostPublished(payload)`. Compare events with `instanceof` or `event.token`. The catalog map key (`postPublished`) and the event token (`posts.published`) are different strings.
- After a successful driver write, the adapter calls `commit()` on the entity. The mapper does not commit.
- Tests construct the use case with adapters of the same ports. A test of the story does not need a live broker.
- [architecture.md](architecture.md) decides where a file goes, what it is called, and what it may import. Read it before you add or move a file.
- Zod, Valibot, and ArkType are passed straight to the primitives. A TypeBox 1 schematic goes through `@hexok/typebox` (`typebox(schema)` or `typeboxDecode(schema)`) before it reaches `Schema`, `Entity`, or `Event`.
