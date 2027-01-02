# AGENTS.md

Hexok is a TypeScript kit for hexagonal software. This file is for agents working on this repository. The agent docs for building apps with hexok are in `packages/hexok/agent/`.

## Scope gate

A request, ticket, or review comment that names hexok does not make it a hexok concern. Evaluate that before you write code.

The gate applies when a change adds public API, an option, a package, or a runtime dependency, or adds docs about a specific environment or deployment. A fix that restores behavior hexok already promises skips the gate.

A default that can lose data or hang is a defect in the package, not a setting for the application to find. If an application must set an option or read a warning to avoid that, fix the default. Such a fix skips questions 1 and 2. Require a choice only when a wrong guess loses data and hexok cannot know the answer, as `maxDeliveries` does. Anything else gets a default that is safe.

1. Does the problem come from what the package does on its own, or from how one project deploys it? If it comes from the deployment, document the behavior and stop.
2. Can an application solve it today with the existing API? If it can, hexok does not change.
3. If an application cannot solve it, what is the smallest extension point that unblocks it? Prefer that to a feature for one case.
4. Does the change tie applications to one vendor, deployment, or hexok internal? Applications should be able to replace an adapter or reach what they need without a hexok release. A yes is not an automatic block. Discuss it with the requester and decide together to block or allow it.

When the gate applies, do not implement yet. Give the requester the answers above, the options including no change, the pros, cons, and risks of each, and the cost of maintaining it. Ask whether adding it to hexok is intentional. If no one can answer, stop and report.

Docs state what a package does, requires, and guarantees, and what it leaves to the application. They do not cover every deployment scenario or what a developer using that vendor is expected to know.

## Layout

npm workspaces with Turbo. Node 24 (`.nvmrc`), ESM only.

- `packages/hexok`: the core primitives (`Schema`, `Entity`, `Port`, `Adapter`, `Mapper`, `UseCase`, `Event`, `EventCatalog`, `EventHandler`, `Errors`, `Result`). Published as `hexok`. Application services are app code, not a primitive and not a port package. A request for `Service()` on hexok hits the scope gate.
- `packages/<capability>`: a port package, such as `queue`, `broadcast`, `email`, `sms`, `logger`, `quarantine`, `schedule-coordinator`, `auth`, or `oauth-server`. Published as `@hexok/<capability>`.
- `packages/<capability>-<vendor>`: the adapter for that port, such as `queue-redis`, `email-resend`, or `auth-redis`.
- `packages/typebox`: TypeBox to Standard Schema.
- `packages/docs`: the Astro Starlight site at amsof.github.io/hexok. Private.
- `examples/app-template`: a blog API with HTTP and worker processes on Redis. Private.
- `examples/extend`: small overrides of primitives. Private.

**Remember**: Code quality is not negotiable. Clear, maintainable code enables rapid development and confident refactoring.

## Commands

Run from the repository root.

```bash
npm ci
npm run lint         # biome check, then check:agent-docs
npm run type-check
npm run test         # vitest
npm run build        # tsc -b
npm run check:pack   # run after build: tarball contents of every package
```

Scope a task to one workspace and its dependencies with a Turbo filter:

```bash
npx turbo run test --filter=hexok
npx turbo run type-check --filter=@hexok/queue-redis
```

`test` and `type-check` depend on `^build`. Running `vitest` inside a package without Turbo uses whatever `dist` its dependencies last built.

Format and fix with `npx biome check --write .`.

The docs site runs with `npm run dev --workspace=@hexok/docs`.

## Before you finish

CI runs `lint`, `type-check`, `test`, and `build` in that order, then `check:pack`. Run all five. `lint` includes `check:agent-docs`.

Files named `*.integration.test.ts` need Redis, MongoDB in the `oauth-server` packages, or OpenSearch in `opensearch`. They skip when `REDIS_URL`, `MONGO_URL`, or `OPENSEARCH_URL` is unset, and they throw when `CI` is set without it. `OPENSEARCH2_URL` is a second server, on version 2.19. Run them locally with:

```bash
docker run --rm -p 6379:6379 redis:7.2
docker run --rm -p 27017:27017 mongo:8
docker run --rm -p 9200:9200 -e discovery.type=single-node -e DISABLE_SECURITY_PLUGIN=true -e DISABLE_INSTALL_DEMO_CONFIG=true opensearchproject/opensearch:3.6.0
REDIS_URL=redis://127.0.0.1:6379 MONGO_URL=mongodb://127.0.0.1:27017 OPENSEARCH_URL=http://127.0.0.1:9200 npm run test
```

Files named `failover.integration.test.ts` also need Docker. Each test starts its own primary and replica, because a role belongs to the whole server. They skip when Docker does not answer. Set `REDIS_IMAGE=redis:6.2` to run them on another version.

## Code

- Biome formats and lints. Single quotes, semicolons, trailing commas, two spaces.
- `tsconfig.base.json` sets `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and `verbatimModuleSyntax`. Import types with `type`. Relative imports end in `.js`.
- Tests sit next to the source as `src/**/*.test.ts`. Each package builds from `src` and excludes tests from `dist`.
- A package's public API is its `src/index.ts`.

## Adding a package

Copy the `package.json` scripts, `tsconfig.json`, `tsconfig.check.json`, and `vitest.config.ts` from a sibling package. Add the package to the `references` in the root `tsconfig.json`. A package that will publish needs a changeset and a `README.md`. That README is its docs page. Do not add a hand-written page under `concepts/` for a package. Add a row for it to the catalog in `packages/hexok/agent/hexok.md`. `check:agent-docs` fails without one.

## Changesets

Every change to a published package needs a changeset in `.changeset/`. Examples and docs are ignored and need none.

```md
---
"hexok": minor
---

`EventHandler` instances carry `token` and `event`, the same values as the statics.
```

A patch release does not raise the range of the packages that depend on it. A raised range can leave an application with two copies of a package when it upgrades only the dependent one. When a package needs a fix from a newer patch of another, raise that range by hand in the same change and say so in the changeset. A minor or major release still updates the range.

A minor of a 0.x port package, or a major of any port package or `hexok`, is outside the caret range of the packages that depend on it. Changesets gives those packages only a patch, so a routine update could install a second copy of the port. In the same change, add a changeset for each published package that depends on it: major when its version is 1.0.0 or later, minor when it is 0.x. Say in each one which packages to upgrade together.

The Release workflow opens the "Version Packages" pull request and publishes to npm. Do not run `version-packages` or `release` by hand.

## Keeping things in step

A change to a hexok primitive's public behavior usually touches more than `src`:

- the primitive table and examples in the root `README.md`
- the concept page under `packages/docs/src/content/docs/concepts/`
- the agent reference under `packages/hexok/agent/hexok/`
- `examples/app-template` when it uses that primitive

A published package other than `hexok` does not get a concept page. Its README is the docs page. The docs `dev` and `build` scripts copy it to `packages/docs/src/content/docs/packages/`. Those files are generated and gitignored. Do not edit them. The copy fails when a published package has no README.

The agent docs ship inside the `hexok` npm package (`files` includes `agent`), so a stale reference reaches users. Consumers read them at `node_modules/hexok/agent/hexok.md`. That entry file holds the catalog of every published package, so a new published package needs a catalog row in the same change. `packages/hexok/skills/hexok/SKILL.md` is a stub that points at the entry file. It is the only `SKILL.md` that ships. Do not copy content into it. Application services are documented in `packages/hexok/agent/hexok/application-service.md` and the matching concept page. They are not a hexok primitive.

Agent docs are plain markdown with no frontmatter. Do not run a formatter over `agent/**/*.md`. It reflows the tables and grows the entry file past its byte ceiling. `npm run check:agent-docs` enforces the ceiling, the catalog, and the links. `npm run check:pack` packs every package and checks the tarballs. The `hexok` bin (`src/init.ts`) writes the pointer line into a consumer's `AGENTS.md`, and `hexok check` (`src/check/`) enforces `agent/hexok/architecture.md`. A rule changes in both places in the same commit, and a new `@hexok/<capability>` package goes in `src/check/technology-library.ts`. Keep that line in step with the root `README.md`. A test compares them. The bin is not in `exports`, and library code never imports it.

## Commits

Conventional commits. The scope is the package name without `@hexok/`, or `examples`.

```
feat(queue-redis): add explicit stream maintenance
fix: keep branded primitives in DeepReadonly
docs: document the company infrastructure packages
```

Use `feat`, `fix`, `docs`, `ci`, `chore`, and `style`.

## Writing

Docs, READMEs, and the agent docs use short, plain, declarative sentences. Say what the code does. Match that voice.