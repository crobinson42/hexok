---
"hexok": minor
---

A `UseCase.context` guard may return `{ input }` so later guards, hooks, and `execute` see that value. `.parseInput()` validates `spec.input` and passes the schema output to `execute`. `InferInput` is the schema's input type.
