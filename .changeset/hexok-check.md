---
"hexok": minor
---

`npx hexok check` checks a project against the architecture reference: layout, names, tokens, import direction, imports between features, and where I/O and `process.env` may appear. It works for the one-package and the two-package layout and uses the project's own `typescript`, or `@typescript/typescript6` beside version 7. `--baseline` records the violations a project already has, so only new ones fail. An optional `hexok-check.json` makes naming and folder rules warnings, and accepts a rule break in chosen files with a reason.
