---
"hexok": minor
---

The agent docs ship as plain markdown at `node_modules/hexok/agent/hexok.md`. The entry file lists every `@hexok/*` package, including ones a project has not installed, and links the concept references (`agent/hexok/*.md`), the build steps, and the conventions. `npx hexok` adds a one-line pointer to the project's `AGENTS.md` or `CLAUDE.md`. It is safe to run twice, and `--dry-run` previews the change. The `hexok` skill is now a short stub that points at the entry file, and the references moved from `skills/hexok/references/` to `agent/hexok/`.

To migrate: run `npx hexok` (use `--file CLAUDE.md` when both files exist, because Claude Code reads only `CLAUDE.md`), delete the old synced `hexok` skill folder by hand from each agent skill directory, and remove `npx skills update` from scripts, CI, and docs.
