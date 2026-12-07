# Agent docs ship as plain markdown in the `hexok` package

Decided 2026-12-06.

## Decision

The `hexok` package ships its agent docs at `node_modules/hexok/agent/hexok.md`. That entry file holds how to use the docs, a catalog of every published package, and the concept table. The concept references, the build steps, and the conventions are under `agent/hexok/`. Consumers add one line to `AGENTS.md` or `CLAUDE.md`. `npx hexok` adds it.

The `hexok` package also ships one stub skill, `skills/hexok/SKILL.md`. It points at the entry file and holds no content. It is the only `SKILL.md` that ships.

Other packages ship no agent docs. A package README is its docs page, and npm always packs it. The catalog row links to it.

## Why

- **Context cost.** A synced skill puts its name and description in the agent's context on every turn. The stub is one entry. The entry file is read only when the task touches hexok.
- **Discovery.** A project's agent saw only the skills of packages it had installed. The catalog lists packages the project does not have, with a cue for when to install each, so the agent stops guessing an API from a package name.
- **Delivery.** `npx skills add` and `npx skills update` need a manual run after each install or update, and they work only where that tool runs. A file in `node_modules` matches the installed version with no tool and no sync. A postinstall that syncs is not an option: npm is moving away from install scripts, and a library never ships one.
- **One hub.** Every hexok project has `hexok`, so it holds the catalog. The catalog needs a row per published package, and `check:agent-docs` fails without one.
- **No agent doc per package.** 23 packages would each duplicate a README that is already their docs page. The two copies would drift.

## Consequences

- Moving the references from `skills/hexok/references/` to `agent/hexok/` and shrinking the skill is a minor release of `hexok`, not a patch. Consumers who synced the old skill must delete it by hand.
- The `hexok` bin (`src/init.ts`) is public surface on the core package. It is a `bin` only. It is not in `exports`, and library code never imports it. A test keeps its pointer line equal to the one in the root README.
- Without `node_modules` (Yarn PnP), an agent reads the files from the repository at the installed tag, or from `llms.txt` on the docs site. The site serves `packages/hexok/agent/` and generates `llms.txt` when it builds.
- Do not run a formatter over `agent/**/*.md`. It reflows the tables and grows the entry file past its byte ceiling.
