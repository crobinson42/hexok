---
"hexok": patch
---

The agent docs have an architecture reference, `agent/hexok/architecture.md`. It decides where code goes, what it is called, and what it may import, for a one-package and a two-package project. The entry file starts with a short version of its placement table.

The other references now agree with it. Event tokens are `<feature>.<past tense>`, an event payload carries ids instead of the whole entity, a repository `get` returns `null` for a missing row, and a handler expects the same event twice. An application service is described as logic that needs a port.

The line `npx hexok` adds now covers adding, moving, and reviewing backend code. A project that already has the line keeps it.
