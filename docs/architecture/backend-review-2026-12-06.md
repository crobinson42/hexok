# Backend review: app template refactor

**Scope:** `examples/app-template/`, the `UseCase` change in `packages/hexok/src/`, the hexok skill (`packages/hexok/skills/hexok/`), and the pending changesets.
**Rules:** backend-architecture skill.
**State reviewed:** uncommitted working tree, 2026-12-06. No code was changed.

## Summary

The pieces are mostly right: the `parseInput` change, feature folders, per-class deps, one class per event file, and a real architecture checker. The template is not in a consistent state, though. The source was moved to the intended nested layout (`src/domain/data`, `src/app/{features,shared}`, `src/infra/{adapters,testing}`, `src/servers/{composition,config,edge}`), but the import map, checker, README, skill and plan still describe the flat `src/data`, `src/features`... layout. Typecheck only passes because it resolves to stale build output in `dist/`.

## High

### 1. The nested layout was not carried through — rule violation (§4, §8)

- `package.json` `imports` map `#data/*` to `./src/data/*`, and the same for every other alias. None of those directories exist any more.
- `tsc --noEmit -p tsconfig.check.json` exits 0, but `--traceResolution` shows `#data/entities/post.js` resolving to `dist/data/entities/post.d.ts`, left over from an earlier build. A clean clone will not build. Vitest's condition list also falls back to `default`, which points at `dist/`, so tests run stale compiled code.
- `node scripts/check-architecture.mjs` fails with 614 violations: 190 `layout`, 422 `import-direction`, 2 `env-read` (`ENV_ENTRY_FILES` lists `src/composition/http.ts`).
- `README.md:22-60`, `packages/hexok/skills/hexok/SKILL.md` (layout bullet) and `docs/plans/app-template-architecture.md` describe the flat layout.

Point every alias at the nested paths (`#data/*` → `./src/domain/data/*`, `#features/*` → `./src/app/features/*`, and so on), update the checker's directory tables and file paths, and update the README and skill. Delete `dist/` before verifying.

### 2. Input is parsed before the caller is checked — rule gap

`src/app/shared/authenticated-use-case.ts`: `.parseInput().guard(requireCaller)`. An anonymous call gets a `VALIDATION` error describing the input schema before it gets `SignInRequired`. Put `.guard(requireCaller)` first. The rules don't cover guard order; they should say authentication runs before input parsing.

## Medium

### 3. `compose.ts` uses overloads and a cast — rule gap (§9)

`src/app/features/posts/compose.ts` overloads `composePosts` on an optional `delivery` bag and returns `core as PostsCore & PostsDelivery`. It exists so the HTTP process never needs mail and SMS senders, which is a real need, but the result is hard to read. The rules say one `compose.ts` per feature and don't address process-specific graphs. Options:
- a. `compose.ts` builds the API graph; `compose-worker.ts` builds handlers and jobs.
- b. One `compose.ts` exporting two plain functions, `composePosts` and `composePostWorkers`, with no overloads.

### 4. `execute` typing does not give callers the input type — rule violation (§1, one name throughout)

`publish-post.ts` annotates `execute` with `z.output<typeof publishPostInput>`, so a caller must pass `emailSubscribers` even though the schema defaults it. The file also exports `PublishPostInput = z.infer<...>`, which nothing in `execute` uses. Either expose `InferInput` for callers or drop the unused alias. The plan's goal was input type for callers, output type inside `execute`.

### 5. Skill and docs

- `SKILL.md`: the layout is one ~90-word bullet. Use a short tree, or point to the template README and the backend-architecture skill instead of restating them. Two copies drift: the skill already describes a different layout from the source.
- `references/application-service.md`: a sentence about annotating `execute` with `z.output` was added to "How to use it". It belongs in `use-case.md`, where it already is.
- Five changesets for one change. Three are doc notes, and `drop-app-template-admin` partly undoes `app-template-layout-skill`. Use one `minor` changeset for `parseInput` and one `patch` for the skill.
- `examples/app-template/README.md` is still about 22 KB of dense prose.

### 6. Architecture checker — rule violation (§1)

`scripts/check-architecture.mjs` is 1,027 lines of untyped JS in a TypeScript repo, and it hard-codes file paths (`ENV_ENTRY_FILES`), which is why the move broke it. Write it in TypeScript and keep the allowed directories and exceptions in one table.

## Low

- `src/servers/config/read.ts` exports `read`. Name it for what it does, e.g. `read-env-value.ts`. (§1)
- `adapters/redis/queue-domain-event-publisher.ts` sits under `redis/`, while `adapters/queue/` holds the other queue code. (§4)
- `edge/blog-api.test.ts` keeps the 2,000-line suite whole. The plan records this; fine for now. (§12)

## Compliant, keep

- `UseCase.context(...).parseInput()` and guards returning `{ input }`: small, composed through `composeGuard`, with tests. The changeset bump (`minor`) is right.
- Customer webhook names stay `post.published` while internal domain events become `posts.published`, so receivers are unaffected.
- Base classes split into `shared/public-use-case.ts`, `authenticated-use-case.ts`, `internal-use-case.ts`, `scheduled-use-case.ts`; `InternalUseCase.call()`.
- Reads moved to `api/queries/` (`who-am-i`, `get-user`, `list-mine`); `internal/` folder removed.
- One event class per file; the webhook catalog keeps only the catalog.
- Per-class deps throughout; `config/` split by concern with tests; queue subscription split into `subscribe-handler`, `handler-group`, `distinct-handler-groups`.

## Order

1. Point `imports`, the checker, README and skill at the nested layout. Delete `dist/`, then typecheck, test and run the checker.
2. Swap the guard order in `authenticated-use-case.ts`.
3. Settle the compose split and the `execute` input typing.
4. Trim the skill, move the misplaced sentence, consolidate changesets.
5. Port the checker to TypeScript.
